import { describe, expect, it } from 'vitest'
import { fontPreviewCachePath } from './fontPreviews'
import { fontTagText } from './fontTags'
import { imageMarkdown } from './images'
import { mediaTagText } from './mediaTags'
import { toolBlockText } from './toolBlocks'
import { STORED_FILE_FOLDERS, UNUSED_FILE_MIN_AGE_MS, cacheEntryKind, cleanupChoice, isHeldCacheEntry, isNamed, oldCacheEntries, oldStoredFiles, removeNamed, removeNamedFiles, storedFilePath, unnamedFiles, type FileRef } from './unusedFiles'

const APP_DIR = '/home/ann/.config/dez'
const CACHE_DIR = '/home/ann/.cache/dez'
const PNG = '5f1c2a9e-0b7d-4c3e-9a51-2d8f6e4b7c10.png'
const WEBP = '0c4e7a51-9b2d-4f6a-8e13-5d7c9a2b4f60.webp'
const SVG = '9a2b4f60-5d7c-4e13-8f6a-0c4e7a519b2d.svg'
const MP4 = 'a_1-b.mp4'
const NOW = 1_800_000_000_000
const OLD = NOW - UNUSED_FILE_MIN_AGE_MS

// The names of `names` that `text` does not hold.
function notNamed(text: string, names: string[] = [PNG, WEBP, MP4]): string[] {
  const left = new Set(names)
  removeNamedFiles(left, text)
  return [...left]
}

describe('STORED_FILE_FOLDERS', () => {
  it('holds the folder of each kind of stored file', () => {
    expect([...STORED_FILE_FOLDERS].sort()).toEqual([
      'assets/audio',
      'assets/fonts',
      'assets/generated/audio',
      'assets/generated/images',
      'assets/generated/video',
      'assets/generated/views',
      'assets/images',
      'assets/video',
    ])
  })
})

describe('storedFilePath', () => {
  it.each([
    `assets/images/${PNG}`,
    `assets/generated/images/${WEBP}`,
    `assets/generated/images/${SVG}`,
    `assets/generated/video/${MP4}`,
    'assets/generated/audio/speech.mp3',
    `assets/video/${MP4}`,
    'assets/audio/voice.wav',
    `assets/generated/views/${PNG}`,
    'assets/fonts/k3x9-Q_1.ttf',
    'assets/fonts/k3x9.otf',
  ])('gives the app-file path of %s', (file) => {
    expect(storedFilePath(`${APP_DIR}/${file}`, APP_DIR)).toBe(file)
  })

  it.each([
    // The temp file of a download or a write that runs.
    `${APP_DIR}/assets/generated/video/${MP4}.4012.7.tmp`,
    `${APP_DIR}/assets/fonts/k3x9.ttf.4012.7.tmp`,
    // Not an image type that Dez stores.
    `${APP_DIR}/assets/images/notes.txt`,
    `${APP_DIR}/assets/generated/views/notes.txt`,
    // Not a name of a copy of a shown picture.
    `${APP_DIR}/assets/generated/views/a.b.png`,
    // A folder below a stored-file folder.
    `${APP_DIR}/assets/images/more/${PNG}`,
    // Another Dez folder.
    `/home/bob/.config/dez/assets/images/${PNG}`,
    `${APP_DIR}/conversations/${PNG}`,
  ])('gives null for %s', (path) => {
    expect(storedFilePath(path, APP_DIR)).toBeNull()
  })
})

describe('oldStoredFiles', () => {
  it('gives the stored files that are old enough, with their sizes', () => {
    const files = oldStoredFiles('assets/images', [
      { name: PNG, updatedAt: OLD, size: 10 },
      { name: 'b.jpg', updatedAt: 0, size: 2_000_000 },
      { name: 'one-ms-young.gif', updatedAt: OLD + 1, size: 3 },
      { name: 'new.png', updatedAt: NOW, size: 4 },
      // A clock that went back must not make a new file look old.
      { name: 'future.png', updatedAt: NOW + 86_400_000, size: 5 },
      { name: 'notes.txt', updatedAt: 0, size: 6 },
      { name: `${PNG}.4012.7.tmp`, updatedAt: 0, size: 7 },
    ], APP_DIR, NOW)

    expect(files).toStrictEqual([
      { root: 'app', path: `assets/images/${PNG}`, size: 10 },
      { root: 'app', path: 'assets/images/b.jpg', size: 2_000_000 },
    ])
  })

  // As the two trash rules: an image folder holds only the image types that
  // Dez stores, and a clip folder holds a clip of any file type.
  it('takes the files that the trash of the folder can delete', () => {
    const entries = [{ name: MP4, updatedAt: 0, size: 1 }, { name: PNG, updatedAt: 0, size: 2 }, { name: SVG, updatedAt: 0, size: 3 }]

    expect(oldStoredFiles('assets/generated/images', entries, APP_DIR, NOW)).toStrictEqual([
      { root: 'app', path: `assets/generated/images/${PNG}`, size: 2 },
      { root: 'app', path: `assets/generated/images/${SVG}`, size: 3 },
    ])
    expect(oldStoredFiles('assets/generated/video', entries, APP_DIR, NOW)).toStrictEqual([
      { root: 'app', path: `assets/generated/video/${MP4}`, size: 1 },
      { root: 'app', path: `assets/generated/video/${PNG}`, size: 2 },
      { root: 'app', path: `assets/generated/video/${SVG}`, size: 3 },
    ])
    expect(oldStoredFiles('assets/audio', entries, APP_DIR, NOW)).toStrictEqual([
      { root: 'app', path: `assets/audio/${MP4}`, size: 1 },
      { root: 'app', path: `assets/audio/${PNG}`, size: 2 },
      { root: 'app', path: `assets/audio/${SVG}`, size: 3 },
    ])
  })

  it('gives no file for a Dez folder whose path the recognizers refuse', () => {
    expect(oldStoredFiles('assets/images', [{ name: PNG, updatedAt: 0, size: 1 }], './.config/dez', NOW)).toEqual([])
  })
})

describe('cacheEntryKind', () => {
  it.each([
    [`media/${MP4}`, 'copy'],
    [`media/${PNG}`, 'copy'],
    // The part file of a download, before Dez moves it.
    ['media/0c4e7a51-9b2d.part', 'download'],
    // The temp files of a write (`PrivateFileWriter`): a download into the
    // part file, and the WAV copy of a speech clip.
    ['media/0c4e7a51-9b2d.part.4012.7.tmp', 'download'],
    [`media/${MP4}.4012.7.tmp`, 'download'],
    ['work/5f1c2a9e-0b7d-4c3e-9a51-2d8f6e4b7c10', 'work'],
    // The kept preview of a font, of this version and of an old one.
    [fontPreviewCachePath('k3x9-Q_1.ttf'), 'preview'],
    ['font-previews/k3x9.otf.v0.json', 'preview'],
    // The temp file of the write of a preview.
    ['font-previews/k3x9.ttf.v1.json.4012.7.tmp', 'download'],
  ])('gives the kind of %s', (path, kind) => {
    expect(cacheEntryKind(path, CACHE_DIR)).toBe(kind)
  })

  it.each([
    'media',
    'media/notes',
    'media/a.b.c',
    'media/.part',
    'media/a.1.2.tmp',
    'media/sub/a.mp4',
    'work',
    'work/a.b',
    'work/a/b.mp4',
    'font-previews',
    'font-previews/k3x9.ttf',
    'font-previews/k3x9.ttf.json',
    'font-previews/a.b.ttf.v1.json',
    'font-previews/notes.4012.7.tmp',
    'font-previews/sub/k3x9.ttf.v1.json',
    `other/${MP4}`,
    `assets/audio/${MP4}`,
  ])('gives null for %s', (path) => {
    expect(cacheEntryKind(path, CACHE_DIR)).toBeNull()
  })

  it('gives no copy for a cache folder whose path the temp copy rule refuses', () => {
    expect(cacheEntryKind(`media/${MP4}`, '/home/ann/.cache/other')).toBeNull()
  })
})

describe('isHeldCacheEntry', () => {
  const held = new Set(['work/w1', 'media/d1.part'])

  it.each([
    ['work/w1', true],
    ['media/d1.part', true],
    // The temp file of the write of a held target.
    ['media/d1.part.4012.7.tmp', true],
    ['work/w2', false],
    ['media/d1.mp4', false],
    ['media/d1.mp4.4012.7.tmp', false],
  ])('tells whether live work holds %s', (path, isHeld) => {
    expect(isHeldCacheEntry(path, held)).toBe(isHeld)
  })
})

describe('oldCacheEntries', () => {
  it('gives the old entries of the cache rule that no live work holds', () => {
    const media = oldCacheEntries('media', [
      { name: MP4, updatedAt: OLD, size: 10 },
      { name: 'young.mp4', updatedAt: OLD + 1, size: 1 },
      { name: 'future.mp4', updatedAt: NOW + 86_400_000, size: 1 },
      { name: 'd1.part', updatedAt: 0, size: 20 },
      { name: 'd2.part.4012.7.tmp', updatedAt: 0, size: 30 },
      { name: 'held.part.4012.7.tmp', updatedAt: 0, size: 1 },
      { name: 'notes', updatedAt: 0, size: 1 },
    ], CACHE_DIR, new Set(['media/held.part']), NOW)
    const work = oldCacheEntries('work', [
      { name: 'w1', updatedAt: 0, size: 0 },
      { name: 'w2', updatedAt: 0, size: 0 },
    ], CACHE_DIR, new Set(['work/w2']), NOW)

    expect([...media, ...work]).toStrictEqual([
      { root: 'cache', path: `media/${MP4}`, size: 10 },
      { root: 'cache', path: 'media/d1.part', size: 20 },
      { root: 'cache', path: 'media/d2.part.4012.7.tmp', size: 30 },
      { root: 'cache', path: 'work/w1', size: 0 },
    ])
  })

  it('gives the old previews of fonts that no live work holds', () => {
    const previews = oldCacheEntries('font-previews', [
      { name: 'k1.ttf.v1.json', updatedAt: OLD, size: 10 },
      { name: 'k2.ttf.v0.json', updatedAt: 0, size: 20 },
      { name: 'k3.ttf.v1.json', updatedAt: OLD + 1, size: 1 },
      { name: 'notes.json', updatedAt: 0, size: 1 },
    ], CACHE_DIR, new Set(), NOW)

    expect(previews).toStrictEqual([
      { root: 'cache', path: 'font-previews/k1.ttf.v1.json', size: 10 },
      { root: 'cache', path: 'font-previews/k2.ttf.v0.json', size: 20 },
    ])
  })
})

describe('cleanupChoice', () => {
  const unused = {
    kind: 'files' as const,
    files: [{ root: 'app' as const, path: 'assets/images/a.png', size: 10 }, { root: 'cache' as const, path: 'work/w1', size: 0 }],
    historyNamed: [{ root: 'app' as const, path: 'assets/images/b.png', size: 200 }],
  }

  it('takes what no text names, and what only a conversation history names only when the user does not count the history', () => {
    expect(cleanupChoice(unused, true)).toStrictEqual({ files: unused.files, bytes: 10 })
    expect(cleanupChoice(unused, false)).toStrictEqual({ files: [...unused.files, ...unused.historyNamed], bytes: 210 })
  })
})

describe('unnamedFiles and isNamed', () => {
  const FONT = 'assets/fonts/k3x9.ttf'
  const files: FileRef[] = [
    { root: 'app', path: FONT },
    { root: 'cache', path: fontPreviewCachePath(FONT) },
    // The preview of an old version, and the temp file of a write: no
    // text keeps them.
    { root: 'cache', path: 'font-previews/k3x9.ttf.v0.json' },
    { root: 'cache', path: `${fontPreviewCachePath(FONT)}.4012.7.tmp` },
    { root: 'cache', path: fontPreviewCachePath('assets/fonts/other.otf') },
  ]

  it('keeps a preview of a font of this version while a text names its font', () => {
    const unnamed = unnamedFiles(files, CACHE_DIR)
    removeNamed(unnamed, fontTagText({ id: 'f', type: 'font/ttf', src: `${APP_DIR}/${FONT}`, name: 'Foco Bold', other: [] }))

    expect([...unnamed.fileNames]).toStrictEqual(['other.otf'])
    expect(files.map((file) => isNamed(file, unnamed, CACHE_DIR))).toStrictEqual([true, true, false, false, false])
  })
})

describe('removeNamedFiles', () => {
  it('takes out the file of an image reference', () => {
    const text = `Look: ${imageMarkdown(`${APP_DIR}/assets/images/${PNG}`, [{ key: 'id', value: 'a' }])} and more`

    expect(notNamed(text)).toEqual([WEBP, MP4])
  })

  it('takes out the file of a media tag', () => {
    const tag = mediaTagText({ kind: 'video', id: 'b', type: 'video/mp4', src: `${APP_DIR}/assets/generated/video/${MP4}`, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })

    expect(notNamed(`A clip:\n${tag}\n`)).toEqual([PNG, WEBP])
  })

  // The block writer escapes the quotes of the JSON in `pictures`
  // (`&quot;<name>&quot;`): the scan must still find the name there.
  it('takes out a picture copy that only the `pictures` attribute of a tool block names', () => {
    const block = toolBlockText({ id: 'call_1', name: 'asset_view', status: 'success', arguments: { assets: '@a' }, result: '@a | image | PNG', pictures: [{ file: PNG, label: 'asset_view: the image @a.' }] })

    expect(block).toContain(`&quot;${PNG}&quot;`)
    expect(notNamed(block)).toEqual([WEBP, MP4])
  })

  it('takes out a file that plain text names, with any route to its folder', () => {
    expect(notNamed(`See ~/.config/dez/assets/generated/images/../images/${WEBP}, please.`)).toEqual([PNG, MP4])
    expect(notNamed(`The file ${PNG}`)).toEqual([WEBP, MP4])
    expect(notNamed(`${MP4} is the file`)).toEqual([PNG, WEBP])
    expect(notNamed(`"${PNG}"${WEBP}:${MP4}`)).toEqual([])
  })

  it('takes out a name that follows another name part', () => {
    expect(notNamed(`copy.of.${PNG}`)).toEqual([WEBP, MP4])
    expect(notNamed(`${PNG}.bak and ${MP4}-old`)).toEqual([WEBP])
  })

  it('keeps a name that is only a part of another name', () => {
    expect(notNamed(`x${PNG} ${WEBP}s _${MP4}`)).toEqual([PNG, WEBP, MP4])
    expect(notNamed(`${PNG.slice(0, -4)} .png ${PNG.replace('.', ' .')}`)).toEqual([PNG, WEBP, MP4])
  })

  it('keeps every name for a text with no name', () => {
    expect(notNamed('')).toEqual([PNG, WEBP, MP4])
    expect(notNamed('.')).toEqual([PNG, WEBP, MP4])
    expect(notNamed('No file here. None... at all.')).toEqual([PNG, WEBP, MP4])
  })

  // A regex for a file name took seconds on such a text.
  it('reads a long run of name characters in a short time', () => {
    const run = 'A'.repeat(2_000_000)
    const start = performance.now()

    expect(notNamed(`${run}${PNG}.${run} /${WEBP}`)).toEqual([PNG, MP4])
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
