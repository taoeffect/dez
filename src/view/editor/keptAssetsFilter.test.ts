import { describe, expect, it } from 'vitest'
import type { MediaTagKind } from '../../model/chat/mediaTags'
import type { ModelFacts } from '../modelLabel'
import { NO_FILTER, NO_MODEL, filterInTrack, filterWithKind, isFiltering, keptAssetShown, keptListHeading, kindOptions, lengthNote, lengthRange, lengthTrack, lengthsToRead, modelOptions, readableClipSrc, shownRowIndex, unknownLengthsTip, withLengthLimit, type ClipLengths, type KeptAssetsFilter } from './keptAssetsFilter'
import type { PanelAsset } from './toolCalls'

const AUDIO = '/home/u/.config/dez/assets/generated/audio'
const VIDEO = '/home/u/.config/dez/assets/generated/video'
const TEMP = '/home/u/.cache/dez/media'
const LINKED = '/home/u/Music/song.wav'

function model(key: string, name: string, providerName: string | null = 'Studio'): ModelFacts {
  return { key, name, tooltipName: key.slice(key.indexOf('/') + 1), providerName }
}

const PAINT = model('studio/paint', 'Paint Pro')
const VOICE = model('studio/voice', 'Voice')

function image(id: string | null, made: ModelFacts | null = null): PanelAsset {
  return { kind: 'image', path: `/home/u/.config/dez/assets/images/${id ?? 'plain'}.png`, id, linked: false, model: made, earlierJob: null }
}

function clip(kind: MediaTagKind, id: string, src: string | null, { linkedSrc = false, made = null }: { linkedSrc?: boolean, made?: ModelFacts | null } = {}): PanelAsset {
  return { kind: 'clip', tag: { kind, id, type: `${kind}/x`, src, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }, linkedSrc, model: made }
}

function font(id: string, name: string | null): PanelAsset {
  return { kind: 'font', tag: { id, type: 'font/ttf', src: `/home/u/.config/dez/assets/fonts/${id}.ttf`, name, other: [] } }
}

/** The ids of the assets of `assets` that the filter `filter` shows. */
function shownIds(assets: readonly PanelAsset[], filter: Partial<KeptAssetsFilter>, lengths: ClipLengths = new Map()): Array<string | null> {
  return assets.filter((asset) => keptAssetShown(asset, { ...NO_FILTER, ...filter }, lengths)).map((asset) => asset.kind === 'image' ? asset.id : asset.tag.id)
}

const MIXED = [
  image('i1', PAINT),
  image(null),
  clip('audio', 'a1', `${AUDIO}/a1.wav`, { made: VOICE }),
  clip('video', 'v1', `${VIDEO}/v1.webm`),
  font('f1', 'Foco Bold'),
  font('f2', null),
]

// The clips of the length rules. `foreign` has the path of `eight`, but in
// a place where a linked path does not count: Dez must not use its length.
const CLIPS = [
  clip('audio', 'one', `${AUDIO}/one.wav`),
  clip('audio', 'three', `${TEMP}/three.wav`),
  clip('audio', 'eight', LINKED, { linkedSrc: true }),
  clip('audio', 'broken', `${AUDIO}/broken.wav`),
  clip('audio', 'waiting', `${AUDIO}/waiting.wav`),
  clip('audio', 'remote', 'https://example.com/r.wav'),
  clip('audio', 'gone', null),
  clip('audio', 'foreign', LINKED),
  clip('video', 'film', `${VIDEO}/film.webm`),
]

const LENGTHS: ClipLengths = new Map([
  [`${AUDIO}/one.wav`, 1.2],
  [`${TEMP}/three.wav`, 3.9],
  [LINKED, 8.6],
  [`${AUDIO}/broken.wav`, null],
  [`${VIDEO}/film.webm`, 20],
])

describe('keptAssetShown', () => {
  it('shows every asset with no filter, an image with no id too', () => {
    expect(isFiltering(NO_FILTER)).toBe(false)
    expect(shownIds(MIXED, {})).toEqual(['i1', null, 'a1', 'v1', 'f1', 'f2'])
  })

  it('filters by kind', () => {
    expect(shownIds(MIXED, { kind: 'image' })).toEqual(['i1', null])
    expect(shownIds(MIXED, { kind: 'audio' })).toEqual(['a1'])
    expect(shownIds(MIXED, { kind: 'video' })).toEqual(['v1'])
    expect(shownIds(MIXED, { kind: 'font' })).toEqual(['f1', 'f2'])
  })

  it('filters by the model that made an asset, and NO_MODEL takes the assets that no model made, the fonts too', () => {
    expect(shownIds(MIXED, { model: PAINT.key })).toEqual(['i1'])
    expect(shownIds(MIXED, { model: NO_MODEL })).toEqual([null, 'v1', 'f1', 'f2'])
  })

  it('finds a part of an id or of a font name, in any case, with no leading @', () => {
    expect(shownIds(MIXED, { text: '@A1' })).toEqual(['a1'])
    expect(shownIds(MIXED, { text: ' @ a1 ' })).toEqual(['a1'])
    expect(shownIds(MIXED, { text: ' i1 ' })).toEqual(['i1'])
    expect(shownIds(MIXED, { text: 'BOLD' })).toEqual(['f1'])
    expect(shownIds(MIXED, { text: 'f' })).toEqual(['f1', 'f2'])
    expect(shownIds(MIXED, { text: 'plain' })).toEqual([])
  })

  it('takes a find text of only spaces or only @ as no filter', () => {
    for (const text of ['   ', '@', ' @ ']) {
      expect(isFiltering({ ...NO_FILTER, text })).toBe(false)
      expect(shownIds(MIXED, { text })).toEqual(['i1', null, 'a1', 'v1', 'f1', 'f2'])
    }
  })

  it('shows a clip of unknown or unread length only with no length limit', () => {
    expect(shownIds(CLIPS, { kind: 'audio' }, LENGTHS)).toEqual(['one', 'three', 'eight', 'broken', 'waiting', 'remote', 'gone', 'foreign'])
    expect(shownIds(CLIPS, { kind: 'audio', maxSeconds: 100 }, LENGTHS)).toEqual(['one', 'three', 'eight'])
  })

  it('compares a length limit with the whole seconds that the player shows', () => {
    expect(shownIds(CLIPS, { kind: 'audio', minSeconds: 3, maxSeconds: 3 }, LENGTHS)).toEqual(['three'])
    expect(shownIds(CLIPS, { kind: 'audio', maxSeconds: 3 }, LENGTHS)).toEqual(['one', 'three'])
    expect(shownIds(CLIPS, { minSeconds: 8 }, LENGTHS)).toEqual(['eight', 'film'])
  })

  it('hides an asset with no length under a length limit', () => {
    expect(shownIds(MIXED, { maxSeconds: 5 }, new Map([[`${AUDIO}/a1.wav`, 2]]))).toEqual(['a1'])
  })

  it('shows only the assets that fit every filter', () => {
    expect(shownIds(MIXED, { kind: 'audio', model: VOICE.key, text: 'a' })).toEqual(['a1'])
    expect(shownIds(MIXED, { kind: 'image', model: VOICE.key })).toEqual([])
    expect(shownIds(MIXED, { kind: 'font', text: 'i1' })).toEqual([])
  })
})

// A mention chip names a kept asset by its row among all the kept assets
// (assetJump.ts), and the long list holds only the rows that it shows.
describe('shownRowIndex', () => {
  it('gives the place of a row among the rows that the filter shows, and null for a hidden row', () => {
    const filter = { ...NO_FILTER, model: NO_MODEL }

    expect(MIXED.map((_, row) => shownRowIndex(MIXED, row, filter, new Map()))).toEqual([null, 0, null, 1, 2, 3])
    expect(MIXED.map((_, row) => shownRowIndex(MIXED, row, NO_FILTER, new Map()))).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('gives null for a row that the assets do not have', () => {
    expect([shownRowIndex(MIXED, MIXED.length, NO_FILTER, new Map()), shownRowIndex(MIXED, -1, NO_FILTER, new Map())]).toEqual([null, null])
  })
})

describe('keptListHeading', () => {
  it('tells how many of the assets a filter shows', () => {
    expect(keptListHeading(1400, 1400, NO_FILTER)).toBe('Kept assets')
    expect(keptListHeading(1400, 1400, { ...NO_FILTER, text: ' @ ' })).toBe('Kept assets')
    expect(keptListHeading(12, 1400, { ...NO_FILTER, kind: 'image' })).toBe('Kept assets: 12 of 1,400')
    expect(keptListHeading(0, 3, { ...NO_FILTER, maxSeconds: 2 })).toBe('Kept assets: 0 of 3')
  })
})

describe('readableClipSrc', () => {
  it('gives the file of a saved clip, of a temp copy, and of a linked clip whose path counts', () => {
    expect(readableClipSrc(CLIPS[0])).toBe(`${AUDIO}/one.wav`)
    expect(readableClipSrc(CLIPS[1])).toBe(`${TEMP}/three.wav`)
    expect(readableClipSrc(CLIPS[2])).toBe(LINKED)
  })

  it('gives no file for a URL, no source, a linked path that does not count, or an asset that is no clip', () => {
    for (const asset of [CLIPS[5], CLIPS[6], CLIPS[7], image('i1'), font('f1', 'Foco')]) expect(readableClipSrc(asset)).toBeNull()
  })
})

describe('kindOptions', () => {
  it('gives each kind of the assets with its count, in one fixed order', () => {
    expect(kindOptions([...MIXED].reverse(), null)).toEqual([
      { value: 'image', label: 'Images (2)' },
      { value: 'audio', label: 'Audio (1)' },
      { value: 'video', label: 'Video (1)' },
      { value: 'font', label: 'Fonts (2)' },
    ])
    expect(kindOptions([], null)).toEqual([])
  })

  it('keeps the selected kind when its last asset went', () => {
    expect(kindOptions([image('i1')], 'video')).toEqual([{ value: 'image', label: 'Images (1)' }, { value: 'video', label: 'Video (0)' }])
  })
})

describe('modelOptions', () => {
  it('gives no option when no asset has a model', () => {
    expect(modelOptions([image('i1'), clip('audio', 'a', null), font('f1', 'Foco')], null, null)).toEqual([])
  })

  it('gives "No model" first, for the assets that no model made and the fonts, then each model by name, with counts', () => {
    const assets = [clip('audio', 'a', null, { made: VOICE }), image('i1', PAINT), image('i2', PAINT), image(null), font('f1', 'Foco')]
    expect(modelOptions(assets, null, null)).toEqual([
      { value: NO_MODEL, label: 'No model (2)' },
      { value: PAINT.key, label: 'Paint Pro (2)' },
      { value: VOICE.key, label: 'Voice (1)' },
    ])
  })

  it('tells models of one name apart by their provider, else by their key', () => {
    const venice = model('venice/flux', 'Flux', 'Venice')
    const fal = model('fal/flux', 'Flux', 'Fal')
    expect(modelOptions([image('a', venice), image('b', fal), image('c', PAINT)], null, null)).toEqual([
      { value: fal.key, label: 'Flux · Fal (1)' },
      { value: venice.key, label: 'Flux · Venice (1)' },
      { value: PAINT.key, label: 'Paint Pro (1)' },
    ])
    const first = model('p1/flux', 'Flux', null)
    const second = model('p2/flux', 'Flux', null)
    expect(modelOptions([image('a', second), image('b', first)], null, null).map(({ label }) => label)).toEqual(['Flux · p1/flux (1)', 'Flux · p2/flux (1)'])
  })

  it('keeps the selected option when its last asset went', () => {
    expect(modelOptions([image('i1', PAINT)], null, 'gone/sketch-2')).toEqual([
      { value: PAINT.key, label: 'Paint Pro (1)' },
      { value: 'gone/sketch-2', label: 'sketch-2 (0)' },
    ])
    expect(modelOptions([image('i1', PAINT)], null, NO_MODEL)).toEqual([{ value: NO_MODEL, label: 'No model (0)' }, { value: PAINT.key, label: 'Paint Pro (1)' }])
    expect(modelOptions([image(null)], null, NO_MODEL)).toEqual([{ value: NO_MODEL, label: 'No model (1)' }])
  })

  it('keeps the name of a selected model that made assets of other kinds only', () => {
    expect(modelOptions([image('i1', PAINT), clip('audio', 'a', null, { made: VOICE })], 'audio', PAINT.key)).toEqual([
      { value: PAINT.key, label: 'Paint Pro (0)' },
      { value: VOICE.key, label: 'Voice (1)' },
    ])
    const venice = model('venice/flux', 'Flux', 'Venice')
    const fal = model('fal/flux', 'Flux', 'Fal')
    expect(modelOptions([image('i1', venice), clip('audio', 'a', null, { made: fal })], 'audio', venice.key)).toEqual([
      { value: fal.key, label: 'Flux · Fal (1)' },
      { value: venice.key, label: 'Flux · Venice (0)' },
    ])
  })

  // An image edit model must not show for Video, nor a lipsync model for
  // Images.
  it('gives only the models of the assets of the selected kind, with their counts', () => {
    const edit = model('studio/nano-banana-2-1-edit', 'nano-banana-2-1-edit')
    const lipsync = model('studio/lipsync', 'Lipsync')
    const assets = [image('i1', edit), clip('video', 'v', null, { made: lipsync }), clip('audio', 'a', null, { made: VOICE }), image('i2'), font('f1', 'Foco')]
    expect(modelOptions(assets, 'video', null)).toEqual([{ value: lipsync.key, label: 'Lipsync (1)' }])
    expect(modelOptions(assets, 'image', null)).toEqual([{ value: NO_MODEL, label: 'No model (1)' }, { value: edit.key, label: 'nano-banana-2-1-edit (1)' }])
    expect(modelOptions(assets, 'audio', null)).toEqual([{ value: VOICE.key, label: 'Voice (1)' }])
    expect(modelOptions(assets, 'font', null)).toEqual([])
    expect(modelOptions(assets, null, null).map(({ label }) => label)).toEqual(['No model (2)', 'Lipsync (1)', 'nano-banana-2-1-edit (1)', 'Voice (1)'])
  })
})

describe('lengthTrack', () => {
  it('counts the clips of the kind by what Dez knows of their length, and ends at the longest whole second', () => {
    expect(lengthTrack(CLIPS, 'audio', LENGTHS)).toEqual({ maxSeconds: 8, readable: 5, pending: 1, unknown: 4 })
  })

  it('has no end while Dez knows no length', () => {
    expect(lengthTrack(CLIPS, 'video', new Map())).toEqual({ maxSeconds: null, readable: 1, pending: 1, unknown: 0 })
    expect(lengthTrack(MIXED, 'video', new Map([[`${VIDEO}/v1.webm`, null]]))).toEqual({ maxSeconds: null, readable: 1, pending: 0, unknown: 1 })
  })
})

describe('the texts of the length slider', () => {
  it('tells the progress of the reads, then that no length is known, in place of the slider', () => {
    expect(lengthNote({ maxSeconds: 8, readable: 40, pending: 28, unknown: 1 })).toBe('Reading the lengths of the clips: 12 of 40')
    expect(lengthNote({ maxSeconds: null, readable: 2, pending: 0, unknown: 3 })).toBe('Dez does not know the length of any of these clips.')
    expect(lengthNote({ maxSeconds: 0, readable: 2, pending: 0, unknown: 0 })).toBeNull()
  })

  it('tells that no clip of the kind is left, in place of the slider', () => {
    expect(lengthNote(lengthTrack([image('i1'), clip('video', 'v1', `${VIDEO}/v1.webm`)], 'audio', new Map()))).toBe('There is no kept clip of this type.')
  })

  it('tells how many clips have an unknown length', () => {
    expect(unknownLengthsTip({ maxSeconds: 8, readable: 5, pending: 0, unknown: 0 })).toBeNull()
    expect(unknownLengthsTip({ maxSeconds: 8, readable: 5, pending: 0, unknown: 1 })).toBe('Dez does not know the length of 1 clip: the list shows it only while the slider sets no limit.')
    expect(unknownLengthsTip({ maxSeconds: 8, readable: 5, pending: 0, unknown: 4 })).toBe('Dez does not know the length of 4 clips: the list shows them only while the slider sets no limit.')
  })
})

describe('lengthsToRead', () => {
  it('gives each file of the clips of the kind that Dez may read and did not read, one time', () => {
    const assets = [...CLIPS, clip('audio', 'one', `${AUDIO}/one.wav`)]
    expect(lengthsToRead(assets, 'audio', new Map())).toEqual([`${AUDIO}/one.wav`, `${TEMP}/three.wav`, LINKED, `${AUDIO}/broken.wav`, `${AUDIO}/waiting.wav`])
    expect(lengthsToRead(assets, 'audio', LENGTHS)).toEqual([`${AUDIO}/waiting.wav`])
    expect(lengthsToRead(assets, 'video', LENGTHS)).toEqual([])
  })
})

describe('the length slider', () => {
  const limits = (minSeconds: number | null, maxSeconds: number | null): KeptAssetsFilter => ({ ...NO_FILTER, kind: 'audio', minSeconds, maxSeconds })

  it('puts a thumb with no limit at its end, and a limit past the end of the track at the end', () => {
    expect(lengthRange(NO_FILTER, 8)).toEqual([0, 8])
    expect(lengthRange(limits(3, 5), 8)).toEqual([3, 5])
    expect(lengthRange(limits(6, 12), 4)).toEqual([4, 4])
  })

  it('sets no limit for a thumb at its end of the track', () => {
    expect(withLengthLimit(NO_FILTER, 'min', 3, 8)).toMatchObject({ minSeconds: 3, maxSeconds: null })
    expect(withLengthLimit(limits(3, null), 'min', 0, 8)).toMatchObject({ minSeconds: null })
    expect(withLengthLimit(NO_FILTER, 'max', 5, 8)).toMatchObject({ minSeconds: null, maxSeconds: 5 })
    expect(withLengthLimit(limits(null, 5), 'max', 8, 8)).toMatchObject({ maxSeconds: null })
    expect(withLengthLimit(NO_FILTER, 'min', 1, 0)).toEqual(NO_FILTER)
    expect(withLengthLimit(NO_FILTER, 'max', 0, 0)).toEqual(NO_FILTER)
  })

  it('stops a thumb at the other thumb', () => {
    expect(withLengthLimit(limits(null, 5), 'min', 7, 8)).toMatchObject({ minSeconds: 5, maxSeconds: 5 })
    expect(withLengthLimit(limits(4, null), 'max', 2, 8)).toMatchObject({ minSeconds: 4, maxSeconds: 4 })
    expect(withLengthLimit(NO_FILTER, 'min', 9, 8)).toMatchObject({ minSeconds: 8, maxSeconds: null })
  })

  it('takes whole seconds', () => {
    expect(withLengthLimit(NO_FILTER, 'min', 2.6, 8)).toMatchObject({ minSeconds: 3 })
  })

  it('clears the length limits for a new kind, and keeps the other filters', () => {
    const filter = { ...limits(2, 5), model: PAINT.key, text: 'x' }
    const assets = [clip('video', 'v1', null, { made: PAINT })]
    expect(filterWithKind(filter, 'video', assets)).toEqual({ kind: 'video', model: PAINT.key, text: 'x', minSeconds: null, maxSeconds: null })
    expect(filterWithKind(filter, 'audio', assets)).toBe(filter)
  })

  it('clears a model that made no asset of the new kind', () => {
    const assets = [image('i1', PAINT), clip('video', 'v1', null, { made: VOICE }), clip('audio', 'a1', null), font('f1', 'Foco')]
    const painted: KeptAssetsFilter = { ...NO_FILTER, kind: 'audio', model: PAINT.key, text: 'x' }
    expect(filterWithKind(painted, 'video', assets)).toEqual({ ...painted, kind: 'video', model: null })
    expect(filterWithKind(painted, 'image', assets)).toEqual({ ...painted, kind: 'image' })
    expect(filterWithKind(painted, null, assets)).toEqual({ ...painted, kind: null })
    // A model made each video, and no model made the fonts.
    const unmarked: KeptAssetsFilter = { ...painted, model: NO_MODEL }
    expect(filterWithKind(unmarked, 'video', assets)).toEqual({ ...unmarked, kind: 'video', model: null })
    expect(filterWithKind(unmarked, 'font', assets)).toEqual({ ...unmarked, kind: 'font' })
  })
})

// The list must show what the slider shows, also after the track got
// shorter under a limit: a trash of the longest clip of the kind.
describe('filterInTrack', () => {
  const limits = (minSeconds: number | null, maxSeconds: number | null): KeptAssetsFilter => ({ ...NO_FILTER, kind: 'audio', minSeconds, maxSeconds })
  // Audio clips of 1 s and 3 s, and two of unknown length; no read waits.
  const READ = [
    clip('audio', 'one', `${AUDIO}/one.wav`),
    clip('audio', 'three', `${TEMP}/three.wav`),
    clip('audio', 'broken', `${AUDIO}/broken.wav`),
    clip('audio', 'remote', 'https://example.com/r.wav'),
    clip('video', 'film', `${VIDEO}/film.webm`),
  ]
  /** The ids that the list of `assets` shows under `filter`. */
  const listed = (assets: readonly PanelAsset[], filter: KeptAssetsFilter, lengths: ClipLengths = LENGTHS) => shownIds(assets, filterInTrack(filter, assets, lengths), lengths)

  it('puts a shortest length past the end of the track at the end, where both thumbs show it', () => {
    expect(filterInTrack(limits(6, null), READ, LENGTHS)).toMatchObject({ minSeconds: 3, maxSeconds: null })
    expect(listed(READ, limits(6, null))).toEqual(['three'])
  })

  it('sets no longest length when its thumb is at the end, so the clips of unknown length show', () => {
    expect(filterInTrack(limits(null, 5), READ, LENGTHS)).toMatchObject({ minSeconds: null, maxSeconds: null })
    expect(filterInTrack(limits(1, 3), READ, LENGTHS)).toMatchObject({ minSeconds: 1, maxSeconds: null })
    expect(listed(READ, limits(null, 5))).toEqual(['one', 'three', 'broken', 'remote'])
  })

  it('sets no limit on a track that ends at 0, or with no known length', () => {
    const short = [clip('audio', 'blip', `${AUDIO}/blip.wav`), clip('audio', 'remote', 'https://example.com/r.wav')]
    const blip: ClipLengths = new Map([[`${AUDIO}/blip.wav`, 0.4]])
    const unknown = READ.slice(2)

    expect(filterInTrack(limits(2, 4), short, blip)).toEqual({ ...NO_FILTER, kind: 'audio' })
    expect(listed(short, limits(2, 4), blip)).toEqual(['blip', 'remote'])
    expect(filterInTrack(limits(2, null), unknown, LENGTHS)).toEqual({ ...NO_FILTER, kind: 'audio' })
    expect(listed(unknown, limits(2, null))).toEqual(['broken', 'remote'])
  })

  it('keeps a filter whose limits are in the track, or that has none', () => {
    const inTrack = limits(1, 2)
    const textOnly = { ...NO_FILTER, kind: 'audio' as const, text: 'o' }

    expect(filterInTrack(inTrack, READ, LENGTHS)).toBe(inTrack)
    expect(filterInTrack(textOnly, READ, LENGTHS)).toBe(textOnly)
  })

  // A read can still make the track longer: a limit past its end now can
  // be in it after the read.
  it('keeps the limits while a read of a length waits', () => {
    const past = limits(null, 5)

    expect(filterInTrack(past, [...READ, clip('audio', 'waiting', `${AUDIO}/waiting.wav`)], LENGTHS)).toBe(past)
  })
})
