import sbp from '@sbp/sbp'
import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState, StateEffect, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { MAX_DATA_FILE_BYTES } from '../../model/chat/dataFiles'
import { MAX_FONT_FILE_BYTES, fontExtension, fontTagText, type FontType } from '../../model/chat/fontTags'
import type { DrawnImage, DrawnMediaType, ImageDrawing, ImageSize } from '../../model/chat/imageDrawing'
import { imageMarkdown } from '../../model/chat/images'
import { FileTooLargeError, MAX_SAVED_CLIP_BYTES } from '../../model/chat/mediaFiles'
import { mediaTagText, type MediaTagData, type MediaTagKind } from '../../model/chat/mediaTags'
import { fontFile, fontHeader } from '../../model/chat/testing'
import type { Role } from '../../model/chat/types'
import { SECTION_SEP, clipboardPasteTransaction, encodePrompt, pillsField, sectionsField } from '../thread/cmEditor'
import { dropFilePaths, dropFiles, filePasteAndDrop, insertSavedFile, pasteFiles } from './imageInsert'
import { markdownImages, renderedImages } from './images'
import { replyLock } from './replyLock'

interface SaveCall {
  bytes: Uint8Array
  mediaType: string
  finish: () => void
  fail: () => void
}

interface ClipSave {
  clip: Pick<MediaTagData, 'kind' | 'type' | 'src' | 'url'>
  options: { bytes: Uint8Array }
}

interface Toast {
  title?: string
  message: string
  variant?: string
}

const IMAGE_FOLDER = '/home/u/.config/dez/assets/images'
const FONT_FOLDER = '/home/u/.config/dez/assets/fonts'
const PNG_BYTES = new Uint8Array([137, 80, 78, 71])
const UNSUPPORTED_DROP_MESSAGE = 'Only images, audio and video clips, fonts, and data files can be dropped into a conversation. '
  + 'Clips must be mp4, webm, mov, mp3, wav, ogg, flac, m4a, aac, or opus files, fonts ttf or otf files, and data files csv, tsv, json, or txt files.'

let saveCalls: SaveCall[] = []
let holdSaves = false
let toasts: Toast[] = []
let activeTabId = 'tab-1'
/** The files that `dez.controller/images/readFile` reads, by path; any
 *  other path fails to read. */
let localFiles = new Map<string, File>()
/** The sizes of the files that are too large to read with a `maxBytes`,
 *  by path. */
let largeFiles = new Map<string, number>()
let reads: [string, { maxBytes?: number }][] = []
let clipSaves: ClipSave[] = []
/** The first bytes of the clip files whose save fails. */
let failingClipSaves = new Set<number>()
/** The copies of data files, in the order of their saves. */
let dataSaves: { tabId: string, text: string, extension: string }[] = []
/** The stored fonts, in the order of their saves. */
let fontSaves: { bytes: Uint8Array, type: FontType }[] = []
let incognitoTabs = new Set<string>()
/** The dropped paths that `dez.controller/images/linkPath` links; it gives
 *  null (copy) for any other path. */
let linkedPaths = new Set<string>()
/** The sizes that `dez.controller/images/fileSize` gives, by path (null for
 *  any other path); it throws for `unsizedPaths`. */
let fileSizes = new Map<string, number>()
let unsizedPaths = new Set<string>()
/** The paths that `dez.controller/images/droppedFilePaths` gives for the
 *  files of an HTML5 drop, by file name (null for any other file). */
let draggedPaths = new Map<string, string>()
let draggedFileReads: string[][] = []
/** What `dez.controller/images/redraw` does with the plan of its caller. */
let redraw: (plan: (size: ImageSize) => ImageDrawing | null, mediaType: DrawnMediaType) => Promise<DrawnImage | null>
let consoleError: MockInstance<typeof console.error>

sbp('sbp/selectors/register', {
  // Names each file after the first byte of its content, so that a test
  // knows the path of each image whatever the order of the saves. With
  // `holdSaves` the test ends each save itself.
  'dez.controller/images/save' (bytes: Uint8Array, mediaType: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const path = savedPath(bytes[0], mediaType === 'image/png' ? 'png' : 'jpg')
      const call = { bytes, mediaType, finish: () => resolve(path), fail: () => reject(new Error('disk full')) }
      saveCalls.push(call)
      if (!holdSaves) call.finish()
    })
  },
  'dez.ui/toast' (_area: string, toast: Toast): void {
    toasts.push(toast)
  },
  'dez.model/tabs/activeId' (): string {
    return activeTabId
  },
  'dez.model/tabs/incognito' (tabId: string): boolean {
    return incognitoTabs.has(tabId)
  },
  // Numbers the copies in the order of their saves, as the controller does
  // in a folder with no data file.
  async 'dez.controller/dataFiles/save' (tabId: string, bytes: Uint8Array, extension: string): Promise<string> {
    dataSaves.push({ tabId, text: new TextDecoder().decode(bytes), extension })
    return `/work/data-${dataSaves.length}.${extension}`
  },
  // Numbers the stored fonts in the order of their saves.
  async 'dez.controller/fonts/save' (bytes: Uint8Array, type: FontType): Promise<string> {
    fontSaves.push({ bytes, type })
    return storedFontPath(fontSaves.length, type)
  },
  'dez.controller/images/readFile' (path: string, options: { maxBytes?: number }): Promise<File> {
    reads.push([path, options])
    const size = largeFiles.get(path)
    if (size !== undefined && options.maxBytes !== undefined && size > options.maxBytes) return Promise.reject(new FileTooLargeError(size, options.maxBytes))
    const file = localFiles.get(path)
    return file ? Promise.resolve(file) : Promise.reject(new Error('The file cannot be read (HTTP 404).'))
  },
  // Names each clip file after the first byte of its content, as the image
  // saves do.
  'dez.controller/media/save' (clip: ClipSave['clip'], options: ClipSave['options']): Promise<string> {
    clipSaves.push({ clip, options })
    if (failingClipSaves.has(options.bytes[0])) return Promise.reject(new Error('disk full'))
    return Promise.resolve(clipPath(clip.kind, options.bytes[0]))
  },
  async 'dez.controller/images/linkPath' (path: string): Promise<string | null> {
    return linkedPaths.has(path) ? path : null
  },
  async 'dez.controller/images/fileSize' (path: string): Promise<number | null> {
    if (unsizedPaths.has(path)) throw new Error('The file cannot be read (HTTP 404).')
    return fileSizes.get(path) ?? null
  },
  async 'dez.controller/images/droppedFilePaths' (files: readonly File[]): Promise<(string | null)[]> {
    draggedFileReads.push(files.map((file) => file.name))
    return files.map((file) => draggedPaths.get(file.name) ?? null)
  },
  'dez.controller/images/redraw' (_file: Blob, plan: (size: ImageSize) => ImageDrawing | null, mediaType: DrawnMediaType): Promise<DrawnImage | null> {
    return redraw(plan, mediaType)
  },
})

function savedPath(firstByte: number, extension = 'png'): string {
  return `${IMAGE_FOLDER}/img${firstByte}.${extension}`
}

/** The reference that an insert of the image saved as `img<firstByte>`
 *  puts in the doc, with its id. */
function reference(firstByte = PNG_BYTES[0], id = 'a', extension = 'png'): string {
  return imageMarkdown(savedPath(firstByte, extension), [{ key: 'id', value: id }])
}

function clipPath(kind: MediaTagKind, firstByte: number): string {
  return `/home/u/.config/dez/assets/${kind}/clip${firstByte}.bin`
}

/** The tag that an insert of the clip saved as `clip<firstByte>` puts in
 *  the doc, with its id. */
function clipTag(kind: MediaTagKind, type: string, firstByte: number, id: string): string {
  return mediaTagText({ kind, id, type, src: clipPath(kind, firstByte), url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
}

function storedFontPath(number: number, type: FontType): string {
  return `${FONT_FOLDER}/font${number}.${fontExtension(type)}`
}

/** The tag that an insert of the font stored as the `number`th puts in the
 *  doc, with its id. */
function fontTag(number: number, type: FontType, id: string, name: string | null = null): string {
  return fontTagText({ id, type, src: storedFontPath(number, type), name, other: [] })
}

function saveCallOf(firstByte: number): SaveCall {
  const call = saveCalls.find((candidate) => candidate.bytes[0] === firstByte)
  if (!call) throw new Error(`No save of image ${firstByte}`)
  return call
}

function png(name = 'shot.png', firstByte = PNG_BYTES[0]): File {
  return new File([new Uint8Array([firstByte, ...PNG_BYTES.subarray(1)])], name, { type: 'image/png' })
}

function jpeg(name = 'photo.jpg'): File {
  return new File([new Uint8Array([255, 216, 255])], name, { type: 'image/jpeg' })
}

function clipFile(name: string, type: string, firstByte: number): File {
  return new File([new Uint8Array([firstByte, 0, 0])], name, { type })
}

/** A clip file whose size is `size`, larger than the test can make; its
 *  bytes are `read`, which the test checks. */
function largeClipFile(name: string, size: number, read: () => Promise<ArrayBuffer>): File {
  const file = clipFile(name, 'video/quicktime', 41)
  Object.defineProperties(file, { size: { value: size }, arrayBuffer: { value: read } })
  return file
}

/** A data file with the text `text`; its type is what the system gives
 *  (often none, for a csv file). */
function dataFile(name: string, text: string, type = ''): File {
  return new File([text], name, { type })
}

/** A TrueType font file `name` whose full name is "Foco Bold". */
function font(name: string): File {
  return new File([fontFile([{ nameId: 4, text: 'Foco Bold' }])], name)
}

/** A file that is no image, no clip, no font, and no data file. */
function pdf(): File {
  return new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' })
}

/** A state of `doc` whose sections have the roles `roles`: all user by
 *  default. A drop links files only into a user section. */
function createState(doc: string, anchor: number, head = anchor, roles: Role[] = doc.split(SECTION_SEP).map(() => 'user')): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.single(anchor, head),
    extensions: [filePasteAndDrop(), markdownImages(), history(), sectionsField.init(() => roles.map((role, index) => ({ id: `s${index}`, role })))],
  })
}

/** A view stand-in: the handlers read the state, dispatch, focus, and map
 *  drop coordinates (here `clientX` is the doc position). Its DOM has no
 *  window, so the focus sets no caret guard (`focusKeepingScroll`). */
function createEditor(doc: string, anchor: number, head = anchor, roles?: Role[]) {
  let state = createState(doc, anchor, head, roles)
  const view = {
    get state() {
      return state
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
    posAtCoords(coords: { x: number }) {
      return coords.x
    },
    contentDOM: { parentElement: null },
    dom: { ownerDocument: { defaultView: null }, contains: () => false },
    focus() {},
  } as unknown as EditorView
  return {
    view,
    doc: () => state.doc.toString(),
    /** Stands for `view.setState` on a tab switch or a compaction. */
    replaceState(next: EditorState) {
      state = next
    },
  }
}

function dataTransfer({ text = '', files = [], items = [] }: { text?: string, files?: File[], items?: File[] }): DataTransfer {
  return {
    types: [...(text ? ['text/plain'] : []), ...(files.length + items.length > 0 ? ['Files'] : [])],
    files,
    items: items.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  } as unknown as DataTransfer
}

function paste(view: EditorView, data: Parameters<typeof dataTransfer>[0]): boolean {
  return pasteFiles({ clipboardData: dataTransfer(data) } as unknown as ClipboardEvent, view)
}

function drop(view: EditorView, pos: number, data: Parameters<typeof dataTransfer>[0]): boolean {
  return dropFiles({ dataTransfer: dataTransfer(data), clientX: pos, clientY: 0 } as unknown as DragEvent, view)
}

beforeEach(() => {
  saveCalls = []
  holdSaves = false
  toasts = []
  activeTabId = 'tab-1'
  localFiles = new Map()
  largeFiles = new Map()
  reads = []
  clipSaves = []
  failingClipSaves = new Set()
  linkedPaths = new Set()
  fileSizes = new Map()
  unsizedPaths = new Set()
  draggedPaths = new Map()
  draggedFileReads = []
  dataSaves = []
  fontSaves = []
  incognitoTabs = new Set()
  redraw = () => Promise.reject(new Error('No image of another type in this test.'))
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
  vi.unstubAllGlobals()
})

/** Locks `view` as the start of a reply of its tab does (replyLock.ts).
 *  The toast of the lock leaves fullscreen first, which reads `document`. */
function startReply(view: EditorView): void {
  vi.stubGlobal('document', { fullscreenElement: null })
  view.dispatch({ effects: StateEffect.appendConfig.of(replyLock(true)) })
}

describe('pasteFiles', () => {
  it('saves a pasted image and puts it in place of the selection, with the caret after it', async () => {
    const editor = createEditor('Look at this: here', 14, 18)

    expect(paste(editor.view, { files: [png()] })).toBe(true)

    await vi.waitFor(() => expect(editor.doc()).toBe(`Look at this: ${reference()}`))
    expect(saveCalls.map((call) => [call.bytes, call.mediaType])).toEqual([[PNG_BYTES, 'image/png']])
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
    expect(renderedImages(editor.view.state)).toHaveLength(1)
  })

  it('leaves a paste with plain text to the text paste, even with an image or a clip', () => {
    const editor = createEditor('', 0)

    expect(paste(editor.view, { text: 'a caption', files: [png()] })).toBe(false)
    expect(paste(editor.view, { text: 'a caption', files: [clipFile('dance.mp4', 'video/mp4', 21)] })).toBe(false)
    expect(saveCalls).toEqual([])
    expect(clipSaves).toStrictEqual([])
  })

  it('leaves a paste without an image, clip, or data file to CodeMirror', () => {
    const editor = createEditor('', 0)

    expect(paste(editor.view, { files: [pdf(), clipFile('movie.mkv', 'video/x-matroska', 21)] })).toBe(false)
    expect(paste(editor.view, {})).toBe(false)
    expect(saveCalls).toEqual([])
    expect(clipSaves).toStrictEqual([])
  })

  it('takes an image that the clipboard lists only in its items', async () => {
    const editor = createEditor('', 0)

    expect(paste(editor.view, { items: [png()] })).toBe(true)

    await vi.waitFor(() => expect(editor.doc()).toBe(reference()))
  })

  it('stores the bytes of a pasted clip as a clip of its kind and type, and puts its tag on a line of its own', async () => {
    const editor = createEditor('see', 3)

    expect(paste(editor.view, { files: [clipFile('dance.mp4', 'video/mp4', 21)] })).toBe(true)

    await vi.waitFor(() => expect(editor.doc()).toBe(`see\n${clipTag('video', 'video/mp4', 21, 'a')}`))
    expect(clipSaves).toStrictEqual([{
      clip: { kind: 'video', type: 'video/mp4', src: null, url: null },
      options: { bytes: new Uint8Array([21, 0, 0]) },
    }])
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
  })

  // A data file is no asset: it takes no id, and no name of the user's
  // file goes into the conversation.
  it('copies a pasted data file into the work folder of the tab and puts its path on a line of its own, with no id', async () => {
    activeTabId = 'tab-2'
    const editor = createEditor('Plot this', 5)

    expect(paste(editor.view, { files: [dataFile('Sales Q3.CSV', 'a,b\n1,2\n'), png()] })).toBe(true)

    const text = `/work/data-1.csv\n${reference()}`
    await vi.waitFor(() => expect(editor.doc()).toBe(`Plot \n${text}\nthis`))
    expect(dataSaves).toStrictEqual([{ tabId: 'tab-2', text: 'a,b\n1,2\n', extension: 'csv' }])
    expect(editor.view.state.selection.main.head).toBe('Plot \n'.length + text.length)
    expect(toasts).toStrictEqual([])
  })

  // The name of the user's file can hold private words, and it goes to no
  // request: the tag has the name that the font itself tells.
  it('stores a pasted font file and puts its tag on a line of its own, with an id and the name from its tables', async () => {
    const editor = createEditor('Use this', 3)

    expect(paste(editor.view, { files: [font('Draft for Acme.TTF')] })).toBe(true)

    const tag = fontTag(1, 'font/ttf', 'a', 'Foco Bold')
    await vi.waitFor(() => expect(editor.doc()).toBe(`Use\n${tag}\n this`))
    expect(fontSaves.map((save) => save.type)).toStrictEqual(['font/ttf'])
    expect(editor.doc()).not.toContain('Acme')
    expect(editor.view.state.selection.main.head).toBe('Use\n'.length + tag.length)
    expect(toasts).toStrictEqual([])
  })
})

describe('inserting the saved images', () => {
  it('puts several images one per line, in file order, without the ones that were not saved', async () => {
    holdSaves = true
    const editor = createEditor('', 0)

    paste(editor.view, { files: [png('a.png', 1), jpeg(), png('c.png', 3)] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(3))
    saveCallOf(3).finish()
    saveCallOf(255).fail()
    saveCallOf(1).finish()

    await vi.waitFor(() => expect(editor.doc()).toBe(`${reference(1)}\n${reference(3, 'b')}`))
  })

  it('puts the images where the paste point moved during the save, after text typed there', async () => {
    holdSaves = true
    const editor = createEditor('Hello world', 5)

    paste(editor.view, { files: [png()] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    editor.view.dispatch({ changes: { from: 0, insert: '> ' } })
    editor.view.dispatch({ changes: { from: 7, insert: '!' }, selection: { anchor: 8 } })
    saveCalls[0].finish()

    await vi.waitFor(() => expect(editor.doc()).toBe(`> Hello!${reference()} world`))
    expect(editor.view.state.selection.main.head).toBe(8 + reference().length)
  })

  it('keeps both images of two pastes over one selection, in the order their saves end', async () => {
    holdSaves = true
    const editor = createEditor('Look at this: here', 14, 18)

    paste(editor.view, { files: [png('a.png', 1)] })
    paste(editor.view, { files: [png('b.png', 2)] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
    editor.view.dispatch({ changes: { from: 0, insert: '> ' } })
    saveCallOf(2).finish()
    await vi.waitFor(() => expect(editor.doc()).toBe(`> Look at this: ${reference(2)}`))
    saveCallOf(1).finish()

    await vi.waitFor(() => expect(editor.doc()).toBe(`> Look at this: ${reference(2)}${reference(1, 'b')}`))
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
  })

  it('keeps text typed over the selection during the save, and puts the image after it', async () => {
    holdSaves = true
    const editor = createEditor('Look at this: here', 14, 18)

    paste(editor.view, { files: [png()] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    editor.view.dispatch({ changes: { from: 14, to: 18, insert: 'there' }, selection: { anchor: 19 } })
    saveCalls[0].finish()

    await vi.waitFor(() => expect(editor.doc()).toBe(`Look at this: there${reference()}`))
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
  })

  it('inserts nothing in a state rebuilt during the save, and says so', async () => {
    holdSaves = true
    const editor = createEditor('first tab', 9)

    paste(editor.view, { files: [png()] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    editor.replaceState(createState('first tab', 9))
    saveCalls[0].finish()

    await vi.waitFor(() => expect(toasts).toEqual([expect.objectContaining({ title: 'Image not inserted', variant: 'warning' })]))
    expect(editor.doc()).toBe('first tab')
  })

  it('inserts nothing after a tab switch that the view has not caught up with', async () => {
    holdSaves = true
    const editor = createEditor('first tab', 9)

    paste(editor.view, { files: [png()] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    activeTabId = 'tab-2'
    saveCalls[0].finish()

    await vi.waitFor(() => expect(toasts).toEqual([expect.objectContaining({ title: 'Image not inserted', variant: 'warning' })]))
    expect(editor.doc()).toBe('first tab')
  })

  it('inserts nothing when a reply started during the save, and says so', async () => {
    holdSaves = true
    const editor = createEditor('first tab', 9)

    paste(editor.view, { files: [png()] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    startReply(editor.view)
    saveCalls[0].finish()

    await vi.waitFor(() => expect(toasts).toEqual([expect.objectContaining({ title: 'Image not inserted', variant: 'warning' })]))
    expect(editor.doc()).toBe('first tab')
  })

  it('leaves a paste and a drop of files to CodeMirror while a reply runs, and stores and reads nothing', () => {
    localFiles.set('/home/u/Pictures/cat.png', png('cat.png'))
    const editor = createEditor('first tab', 9)
    startReply(editor.view)

    expect(paste(editor.view, { files: [png()] })).toBe(false)
    expect(drop(editor.view, 9, { files: [png()] })).toBe(false)
    dropFilePaths(editor.view, ['/home/u/Pictures/cat.png'], { x: 9, y: 0 })

    expect(saveCalls).toEqual([])
    expect(reads).toEqual([])
    expect(draggedFileReads).toEqual([])
    expect(editor.doc()).toBe('first tab')
  })

  it('stores an image of another type as a PNG, drawn whole at its own size', async () => {
    // The drawn PNG starts with byte 7, so the saved file name tells the PNG
    // from the BMP (byte 66).
    const drawings: unknown[] = []
    redraw = async (plan, mediaType) => {
      drawings.push([plan({ width: 40, height: 30 }), mediaType])
      return { bytes: new Uint8Array([7, ...PNG_BYTES.subarray(1)]), mediaType, width: 40, height: 30 }
    }
    const editor = createEditor('', 0)
    const bitmap = new File([new Uint8Array([66, 77])], 'scan.bmp', { type: 'image/bmp' })

    paste(editor.view, { files: [bitmap] })

    await vi.waitFor(() => expect(editor.doc()).toBe(reference(7)))
    expect(saveCalls.map((call) => call.mediaType)).toEqual(['image/png'])
    expect(drawings).toStrictEqual([[{ crop: { x: 0, y: 0, width: 40, height: 30 }, width: 40, height: 30 }, 'image/png']])
    expect(toasts).toEqual([])
  })

  it('leaves out an image of another type that the webview cannot decode, with a warning', async () => {
    redraw = () => Promise.reject(new Error('unknown image format'))
    const editor = createEditor('', 0)
    const bitmap = new File([new Uint8Array([66, 77])], 'scan.bmp', { type: 'image/bmp' })

    paste(editor.view, { files: [bitmap, png()] })

    await vi.waitFor(() => expect(editor.doc()).toBe(reference()))
    expect(saveCalls.map((call) => call.mediaType)).toEqual(['image/png'])
    expect(toasts).toEqual([expect.objectContaining({ title: 'Image not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('scan.bmp')
  })

  it('gives the images a line of their own next to a prompt pill, so that they show', async () => {
    const pill = encodePrompt('p1', 'Describe this', true)
    const editor = createEditor(`Please: ${pill} thanks`, 8 + pill.length)

    paste(editor.view, { files: [png()] })

    await vi.waitFor(() => expect(editor.doc()).toBe(`Please: ${pill}\n${reference()}\n thanks`))
    expect(renderedImages(editor.view.state)).toHaveLength(1)
    expect(editor.view.state.selection.main.head).toBe(editor.doc().indexOf('\n thanks'))
  })
})

describe('dropFiles', () => {
  it('puts dropped images at the drop point', async () => {
    const editor = createEditor('one two', 0)

    expect(drop(editor.view, 4, { files: [png()] })).toBe(true)

    await vi.waitFor(() => expect(editor.doc()).toBe(`one ${reference()}two`))
    expect(editor.view.state.selection.main.head).toBe(4 + reference().length)
  })

  it('keeps a drop on a role pill out of the separator line', async () => {
    const doc = `question\n${SECTION_SEP}\nanswer`
    const editor = createEditor(doc, 0)

    drop(editor.view, doc.indexOf(SECTION_SEP), { files: [png('a.png', 1)] })
    await vi.waitFor(() => expect(editor.doc()).toBe(`question\n${reference(1)}\n${SECTION_SEP}\nanswer`))
    drop(editor.view, editor.doc().indexOf(SECTION_SEP) + 1, { files: [png('b.png', 2)] })

    await vi.waitFor(() => expect(editor.doc()).toBe(`question\n${reference(1)}\n${SECTION_SEP}\n${reference(2, 'b')}\nanswer`))
  })

  it('puts dropped images and clips in file order, the clips each on a whole line, with the caret after the last one', async () => {
    const editor = createEditor('one two', 0)
    const files = [png('a.png', 1), clipFile('dance.mp4', 'video/mp4', 21), clipFile('song.MP3', '', 22)]

    expect(drop(editor.view, 4, { files })).toBe(true)

    const text = `${reference(1)}\n${clipTag('video', 'video/mp4', 21, 'b')}\n${clipTag('audio', 'audio/mpeg', 22, 'c')}`
    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${text}\ntwo`))
    expect(editor.view.state.selection.main.head).toBe('one \n'.length + text.length)
    expect(clipSaves.map(({ clip }) => [clip.kind, clip.type])).toStrictEqual([['video', 'video/mp4'], ['audio', 'audio/mpeg']])
    expect(toasts).toStrictEqual([])
  })

  it('leaves out the files that are not images, clips, or data files, with a toast', async () => {
    const editor = createEditor('', 0)

    expect(drop(editor.view, 0, { files: [pdf(), clipFile('movie.mkv', 'video/x-matroska', 21), png()] })).toBe(true)
    expect(drop(editor.view, 0, { files: [pdf()] })).toBe(true)

    await vi.waitFor(() => expect(editor.doc()).toBe(reference()))
    expect(saveCalls).toHaveLength(1)
    expect(clipSaves).toStrictEqual([])
    expect(toasts.map((toast) => toast.message)).toStrictEqual([UNSUPPORTED_DROP_MESSAGE, UNSUPPORTED_DROP_MESSAGE])
  })

  it('leaves out a clip that is larger than the clips that Dez stores, without reading it', async () => {
    const read = vi.fn(() => Promise.resolve(new ArrayBuffer(3)))
    const editor = createEditor('', 0)

    drop(editor.view, 0, { files: [largeClipFile('trip.mov', 1.5 * 1024 ** 3, read), png()] })

    await vi.waitFor(() => expect(editor.doc()).toBe(reference()))
    expect(read).not.toHaveBeenCalled()
    expect(clipSaves).toStrictEqual([])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Clip not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('trip.mov')
    expect(toasts[0].message).toContain('1.5 GB')
    expect(toasts[0].message).toContain('1.0 GB')
  })

  it('inserts the other files when a clip save fails', async () => {
    failingClipSaves = new Set([21])
    const editor = createEditor('', 0)

    drop(editor.view, 0, { files: [clipFile('dance.mp4', 'video/mp4', 21), clipFile('song.mp3', 'audio/mpeg', 22)] })

    await vi.waitFor(() => expect(editor.doc()).toBe(clipTag('audio', 'audio/mpeg', 22, 'a')))
    expect(clipSaves).toHaveLength(2)
  })

  it('takes a clip insert back in one undo step', async () => {
    const editor = createEditor('see', 3)

    drop(editor.view, 3, { files: [clipFile('dance.mp4', 'video/mp4', 21)] })
    await vi.waitFor(() => expect(editor.doc()).toBe(`see\n${clipTag('video', 'video/mp4', 21, 'a')}`))

    let undone = editor.view.state
    expect(undo({ state: undone, dispatch: (tr) => { undone = tr.state } })).toBe(true)
    expect(undone.doc.toString()).toBe('see')
  })

  it('says which files it did not insert in a state rebuilt during the save', async () => {
    holdSaves = true
    const editor = createEditor('first tab', 9)

    drop(editor.view, 9, { files: [png(), clipFile('dance.mp4', 'video/mp4', 21), font('Foco.ttf'), dataFile('a.csv', 'x')] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(1))
    editor.replaceState(createState('first tab', 9))
    saveCalls[0].finish()

    await vi.waitFor(() => expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Image, clip, font, and data file not inserted', variant: 'warning' })]))
    expect(editor.doc()).toBe('first tab')
  })

  it('leaves a drag without files to CodeMirror', () => {
    const editor = createEditor('', 0)

    expect(drop(editor.view, 0, { text: 'moved text' })).toBe(false)
  })

  it('links the files of a drop that have a path out of the temp and Dez folders, and copies the others, with one path read per drop', async () => {
    draggedPaths = new Map([['a.png', '/Users/u/a.png'], ['dance.mp4', '/Users/u/dance.mp4'], ['b.png', '/private/tmp/b.png']])
    linkedPaths = new Set(['/Users/u/a.png', '/Users/u/dance.mp4'])
    const editor = createEditor('one two', 0)

    drop(editor.view, 4, { files: [png('a.png', 1), clipFile('dance.mp4', 'video/mp4', 21), png('b.png', 2), pdf()] })
    drop(editor.view, 0, { files: [pdf()] })

    const linkedImage = imageMarkdown('/Users/u/a.png', [{ key: 'id', value: 'a' }])
    const linkedClip = mediaTagText({ kind: 'video', id: 'b', type: 'video/mp4', src: '/Users/u/dance.mp4', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${linkedImage}\n${linkedClip}\n${reference(2, 'c')}\ntwo`))
    expect(draggedFileReads).toStrictEqual([['a.png', 'dance.mp4', 'b.png', 'report.pdf']])
    expect(saveCalls.map((call) => call.bytes[0])).toStrictEqual([2])
    expect(clipSaves).toStrictEqual([])
    expect(toasts.map((toast) => toast.message)).toStrictEqual([UNSUPPORTED_DROP_MESSAGE, UNSUPPORTED_DROP_MESSAGE])
  })

  // The tools and the code of a model read a data file only in the work
  // folder, and a font tag names only a stored font, so a drop that links
  // its images and clips copies both.
  it('copies a dropped data file and font where it could link, and gives the ids to the images, fonts, and clips only', async () => {
    draggedPaths = new Map([['a.png', '/Users/u/a.png'], ['sales.csv', '/Users/u/sales.csv'], ['Foco.ttf', '/Users/u/Foco.ttf']])
    linkedPaths = new Set(['/Users/u/a.png', '/Users/u/sales.csv', '/Users/u/Foco.ttf'])
    const editor = createEditor('one two', 0)

    drop(editor.view, 4, { files: [png('a.png', 1), dataFile('sales.csv', 'a,b\n'), font('Foco.ttf'), clipFile('dance.mp4', 'video/mp4', 21)] })

    const linkedImage = imageMarkdown('/Users/u/a.png', [{ key: 'id', value: 'a' }])
    const text = `${linkedImage}\n/work/data-1.csv\n${fontTag(1, 'font/ttf', 'b', 'Foco Bold')}\n${clipTag('video', 'video/mp4', 21, 'c')}`
    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${text}\ntwo`))
    expect(dataSaves).toStrictEqual([{ tabId: 'tab-1', text: 'a,b\n', extension: 'csv' }])
    expect(fontSaves).toHaveLength(1)
    expect(toasts).toStrictEqual([])
  })

  it('copies a data file of up to the data file limit, and leaves out a larger one without reading it', async () => {
    const largeRead = vi.fn(() => Promise.resolve(new ArrayBuffer(1)))
    const atLimit = dataFile('a.json', '[]')
    const tooLarge = dataFile('log.txt', 'x')
    Object.defineProperty(atLimit, 'size', { value: MAX_DATA_FILE_BYTES })
    Object.defineProperties(tooLarge, { size: { value: MAX_DATA_FILE_BYTES + 1 }, arrayBuffer: { value: largeRead } })
    const editor = createEditor('', 0)

    drop(editor.view, 0, { files: [tooLarge, atLimit] })

    await vi.waitFor(() => expect(editor.doc()).toBe('/work/data-1.json'))
    expect(largeRead).not.toHaveBeenCalled()
    expect(dataSaves).toStrictEqual([{ tabId: 'tab-1', text: '[]', extension: 'json' }])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Data file not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('log.txt')
    expect(toasts[0].message).toContain('50.0 MB')
  })

  // The card and the tools need a font, and a model cannot read a font
  // file to see that it is broken, so Dez checks the bytes before the save.
  // The type of the stored font is that of its bytes, not of its ending.
  it('stores a font file whose bytes are a font, as the type of its bytes, and leaves out one whose bytes are no font', async () => {
    const editor = createEditor('', 0)

    drop(editor.view, 0, { files: [dataFile('Fake.ttf', 'a font, says its name'), new File([fontHeader('OTTO')], 'Title.ttf')] })

    await vi.waitFor(() => expect(editor.doc()).toBe(fontTag(1, 'font/otf', 'a')))
    expect(fontSaves.map((save) => save.type)).toStrictEqual(['font/otf'])
    expect(dataSaves).toStrictEqual([])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Font not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('Fake.ttf: the file is no TrueType or OpenType font')
  })

  it('leaves out a font file that is larger than the font limit without reading it, with the advice of a font', async () => {
    const largeRead = vi.fn(() => Promise.resolve(new ArrayBuffer(1)))
    const tooLarge = font('Noto.ttf')
    Object.defineProperties(tooLarge, { size: { value: MAX_FONT_FILE_BYTES + 1 }, arrayBuffer: { value: largeRead } })
    const editor = createEditor('', 0)

    drop(editor.view, 0, { files: [tooLarge] })

    await vi.waitFor(() => expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Font not added', variant: 'warning' })]))
    expect(toasts[0].message).toContain('Use a smaller font file')
    expect(largeRead).not.toHaveBeenCalled()
    expect(fontSaves).toStrictEqual([])
    expect(editor.doc()).toBe('')
  })

  // A linked path counts only in a user section: in an agent section the
  // reference would show as its source and go to no request.
  it('copies the files of a drop into an agent section, without reading their paths', async () => {
    draggedPaths = new Map([['a.png', '/Users/u/a.png'], ['dance.mp4', '/Users/u/dance.mp4']])
    linkedPaths = new Set(['/Users/u/a.png', '/Users/u/dance.mp4'])
    const doc = `question\n${SECTION_SEP}\nanswer`
    const editor = createEditor(doc, 0, 0, ['user', 'agent'])

    drop(editor.view, doc.length, { files: [png('a.png', 1), clipFile('dance.mp4', 'video/mp4', 21)] })

    await vi.waitFor(() => expect(editor.doc()).toBe(`${doc}\n${reference(1)}\n${clipTag('video', 'video/mp4', 21, 'b')}`))
    expect(draggedFileReads).toStrictEqual([])
    expect(saveCalls.map((call) => call.bytes[0])).toStrictEqual([1])
    expect(clipSaves.map(({ options }) => options.bytes[0])).toStrictEqual([21])
  })
})

describe('dropFilePaths', () => {
  it('reads the dropped image files by path and puts them at the drop point, without reading the other files', async () => {
    localFiles = new Map([['/home/u/Pictures/a.png', png('a.png', 1)], ['/home/u/Pictures/b.JPG', jpeg('b.JPG')]])
    const editor = createEditor('one two', 0)

    dropFilePaths(editor.view, ['/home/u/Pictures/a.png', '/home/u/report.pdf', '/home/u/movie.mkv', '/home/u/Pictures/b.JPG'], { x: 4, y: 0 })

    const references = `${reference(1)}\n${reference(255, 'b', 'jpg')}`
    await vi.waitFor(() => expect(editor.doc()).toBe(`one ${references}two`))
    expect(editor.view.state.selection.main.head).toBe(4 + references.length)
    expect(reads).toStrictEqual([['/home/u/Pictures/a.png', {}], ['/home/u/Pictures/b.JPG', {}]])
    expect(toasts.map((toast) => toast.message)).toStrictEqual([UNSUPPORTED_DROP_MESSAGE])
  })

  it('reads a dropped data file by path up to the data file limit, and copies it where it could link', async () => {
    localFiles = new Map([['/home/u/sales.tsv', dataFile('sales.tsv', 'a\tb\n')]])
    largeFiles = new Map([['/home/u/big.json', MAX_DATA_FILE_BYTES + 1]])
    linkedPaths = new Set(['/home/u/sales.tsv'])
    const editor = createEditor('one two', 0)

    dropFilePaths(editor.view, ['/home/u/big.json', '/home/u/sales.tsv'], { x: 4, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe('one \n/work/data-1.tsv\ntwo'))
    expect(reads).toStrictEqual([['/home/u/big.json', { maxBytes: MAX_DATA_FILE_BYTES }], ['/home/u/sales.tsv', { maxBytes: MAX_DATA_FILE_BYTES }]])
    expect(dataSaves).toStrictEqual([{ tabId: 'tab-1', text: 'a\tb\n', extension: 'tsv' }])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Data file not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('big.json')
  })

  it('reads a dropped font by path up to the font limit, and stores it where it could link', async () => {
    localFiles = new Map([['/home/u/Fonts/Foco.TTF', font('Foco.TTF')]])
    largeFiles = new Map([['/home/u/Fonts/Big.otf', MAX_FONT_FILE_BYTES + 1]])
    linkedPaths = new Set(['/home/u/Fonts/Foco.TTF'])
    const editor = createEditor('one two', 0)

    dropFilePaths(editor.view, ['/home/u/Fonts/Big.otf', '/home/u/Fonts/Foco.TTF'], { x: 4, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${fontTag(1, 'font/ttf', 'a', 'Foco Bold')}\ntwo`))
    expect(reads).toStrictEqual([['/home/u/Fonts/Big.otf', { maxBytes: MAX_FONT_FILE_BYTES }], ['/home/u/Fonts/Foco.TTF', { maxBytes: MAX_FONT_FILE_BYTES }]])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Font not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('Use a smaller font file')
  })

  it('reads the dropped clip files by path, up to the size of the clips that Dez stores, and puts their tags at the drop point', async () => {
    localFiles = new Map([
      ['/home/u/Pictures/a.png', png('a.png', 1)],
      ['/home/u/Videos/dance.mp4', clipFile('dance.mp4', '', 21)],
      ['/home/u/Music/song.MP3', clipFile('song.MP3', '', 22)],
    ])
    const editor = createEditor('one two', 0)

    dropFilePaths(editor.view, ['/home/u/Pictures/a.png', '/home/u/Videos/dance.mp4', '/home/u/Music/song.MP3'], { x: 4, y: 0 })

    const text = `${reference(1)}\n${clipTag('video', 'video/mp4', 21, 'b')}\n${clipTag('audio', 'audio/mpeg', 22, 'c')}`
    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${text}\ntwo`))
    expect(editor.view.state.selection.main.head).toBe('one \n'.length + text.length)
    expect(reads).toStrictEqual([
      ['/home/u/Pictures/a.png', {}],
      ['/home/u/Videos/dance.mp4', { maxBytes: MAX_SAVED_CLIP_BYTES }],
      ['/home/u/Music/song.MP3', { maxBytes: MAX_SAVED_CLIP_BYTES }],
    ])
    expect(toasts).toStrictEqual([])
  })

  it('leaves out a dropped clip that is larger than the clips that Dez stores', async () => {
    localFiles = new Map([['/tmp/a.png', png('a.png', 1)]])
    largeFiles = new Map([['/tmp/trip.mov', 1.5 * 1024 ** 3]])
    const editor = createEditor('', 0)

    dropFilePaths(editor.view, ['/tmp/trip.mov', '/tmp/a.png'], { x: 0, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(reference(1)))
    expect(clipSaves).toStrictEqual([])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Clip not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('trip.mov')
    expect(toasts[0].message).toContain('1.5 GB')
    expect(toasts[0].message).toContain('1.0 GB')
  })

  it('leaves out an image that cannot be read, with a warning', async () => {
    localFiles = new Map([['/tmp/a.png', png('a.png', 1)]])
    const editor = createEditor('', 0)

    dropFilePaths(editor.view, ['/tmp/gone.png', '/tmp/a.png'], { x: 0, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(reference(1)))
    expect(toasts).toEqual([expect.objectContaining({
      title: 'Image not added',
      message: 'Dez cannot read gone.png: the file was moved or deleted, or Dez has no permission to read it. Check the file, and drop it again.'
        + '\n\nDetails: The file cannot be read (HTTP 404).',
      variant: 'warning',
    })])
  })

  it('puts a drop of links, with no local file, in as text', () => {
    const editor = createEditor('see ', 0)

    dropFilePaths(editor.view, ['https://example.com/a'], { x: 4, y: 0 })

    expect(editor.doc()).toBe('see https://example.com/a')
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
    expect(reads).toStrictEqual([])
    expect(toasts).toEqual([])
  })

  it('links a dropped image and clip that are out of the temp and Dez folders, without reading or storing them', async () => {
    const photo = '/home/u/Pictures/My photo (1).JPG'
    const dance = '/home/u/Videos/dance.mp4'
    linkedPaths = new Set([photo, dance])
    fileSizes = new Map([[dance, 3]])
    const editor = createEditor('one two', 0)

    dropFilePaths(editor.view, [photo, dance], { x: 4, y: 0 })

    const linkedImage = imageMarkdown(photo, [{ key: 'id', value: 'a' }])
    const linkedClip = mediaTagText({ kind: 'video', id: 'b', type: 'video/mp4', src: dance, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    await vi.waitFor(() => expect(editor.doc()).toBe(`one \n${linkedImage}\n${linkedClip}\ntwo`))
    expect(reads).toStrictEqual([])
    expect(saveCalls).toStrictEqual([])
    expect(clipSaves).toStrictEqual([])
    expect(toasts).toStrictEqual([])
  })

  it('copies a dropped image of a type that Dez stores as a PNG, and a clip whose size it cannot read', async () => {
    linkedPaths = new Set(['/home/u/scan.bmp', '/home/u/song.mp3'])
    unsizedPaths = new Set(['/home/u/song.mp3'])
    localFiles = new Map([
      ['/home/u/scan.bmp', new File([new Uint8Array([66, 77])], 'scan.bmp', { type: 'image/bmp' })],
      ['/home/u/song.mp3', clipFile('song.mp3', '', 22)],
    ])
    redraw = async (_plan, mediaType) => ({ bytes: new Uint8Array([7, ...PNG_BYTES.subarray(1)]), mediaType, width: 4, height: 3 })
    const editor = createEditor('', 0)

    dropFilePaths(editor.view, ['/home/u/scan.bmp', '/home/u/song.mp3'], { x: 0, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(`${reference(7)}\n${clipTag('audio', 'audio/mpeg', 22, 'b')}`))
    expect(reads.map(([path]) => path)).toStrictEqual(['/home/u/scan.bmp', '/home/u/song.mp3'])
    expect(consoleError).toHaveBeenCalledWith('Failed to read the size of a dropped clip:', expect.any(Error))
    expect(toasts).toStrictEqual([])
  })

  it('leaves out a linked clip that is larger than the clips that Dez stores, without reading it', async () => {
    linkedPaths = new Set(['/home/u/trip.mov', '/home/u/a.png'])
    fileSizes = new Map([['/home/u/trip.mov', 1.5 * 1024 ** 3]])
    const editor = createEditor('', 0)

    dropFilePaths(editor.view, ['/home/u/trip.mov', '/home/u/a.png'], { x: 0, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(imageMarkdown('/home/u/a.png', [{ key: 'id', value: 'a' }])))
    expect(reads).toStrictEqual([])
    expect(toasts).toStrictEqual([expect.objectContaining({ title: 'Clip not added', variant: 'warning' })])
    expect(toasts[0].message).toContain('trip.mov')
    expect(toasts[0].message).toContain('1.5 GB')
  })

  it('links a dropped file only into a user section, also for a drop on either side of an agent pill', async () => {
    const photo = '/home/u/Pictures/a.png'
    linkedPaths = new Set([photo])
    localFiles = new Map([[photo, png('a.png', 1)]])
    const doc = `question\n${SECTION_SEP}\nanswer`
    const editor = createEditor(doc, 0, 0, ['user', 'agent'])

    // Before the separator: the end of the user section.
    dropFilePaths(editor.view, [photo], { x: doc.indexOf(SECTION_SEP), y: 0 })
    const linked = `question\n${imageMarkdown(photo, [{ key: 'id', value: 'a' }])}\n${SECTION_SEP}\n`
    await vi.waitFor(() => expect(editor.doc()).toBe(`${linked}answer`))
    expect(reads).toStrictEqual([])
    // After the separator: the start of the agent section.
    dropFilePaths(editor.view, [photo], { x: linked.length - 1, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(`${linked}${reference(1, 'b')}\nanswer`))
    expect(reads).toStrictEqual([[photo, {}]])
  })
})

// An incognito request offers no Dez tools, so no model could read a data
// file (`requestParts`). A font is an asset, as a clip is: the tab takes it.
describe('data files in an incognito tab', () => {
  it('leaves out the data files of a paste or a drop unread, with one toast, and adds the other files', async () => {
    incognitoTabs = new Set(['tab-1'])
    const read = vi.fn(() => Promise.resolve(new ArrayBuffer(1)))
    const notes = dataFile('notes.txt', 'hi', 'text/plain')
    Object.defineProperty(notes, 'arrayBuffer', { value: read })
    const editor = createEditor('', 0)

    expect(paste(editor.view, { files: [notes, dataFile('b.json', '{}')] })).toBe(true)
    expect(drop(editor.view, 0, { files: [dataFile('a.csv', 'x'), png(), font('Foco.ttf')] })).toBe(true)
    dropFilePaths(editor.view, ['/home/u/a.csv', '/home/u/report.pdf'], { x: 0, y: 0 })

    await vi.waitFor(() => expect(editor.doc()).toBe(`${reference()}\n${fontTag(1, 'font/ttf', 'b', 'Foco Bold')}`))
    expect(read).not.toHaveBeenCalled()
    expect(reads).toStrictEqual([])
    expect(dataSaves).toStrictEqual([])
    expect(toasts.map((toast) => toast.title ?? toast.message)).toStrictEqual(['Data file not added', 'Data file not added', 'Data file not added', UNSUPPORTED_DROP_MESSAGE])
  })
})

describe('image and clip ids', () => {
  const stored = (name: string, id?: string) => imageMarkdown(`${IMAGE_FOLDER}/${name}.png`, id ? [{ key: 'id', value: id }] : [])

  /** A one-section state with undo history, with the caret at the end. */
  function historyState(doc: string): EditorState {
    return EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [filePasteAndDrop(), history(), sectionsField.init(() => [{ id: 's1', role: 'user' }]), pillsField.init(() => new Map())],
    })
  }

  function undoOnce(state: EditorState): EditorState {
    let next = state
    expect(undo({ state, dispatch: (tr) => { next = tr.state } })).toBe(true)
    return next
  }

  it('gives images from saves in flight the next ids, in the order they go in', async () => {
    holdSaves = true
    const doc = `${stored('kept', 'b')} `
    const editor = createEditor(doc, doc.length)

    paste(editor.view, { files: [png('one.png', 1)] })
    paste(editor.view, { files: [png('two.png', 2)] })
    await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
    saveCallOf(2).finish()
    await vi.waitFor(() => expect(editor.doc()).toBe(doc + reference(2, 'c')))
    saveCallOf(1).finish()

    await vi.waitFor(() => expect(editor.doc()).toBe(doc + reference(2, 'c') + reference(1, 'd')))
  })

  it.each(['input.paste', 'input.drop'])('gives the images of an %s new ids where they have none or clash, in one undo step', (userEvent) => {
    const doc = `${stored('a', 'a')}\n`
    const state = historyState(doc)
    const text = `${stored('b', 'a')} ${stored('a', 'a')} ${stored('c')}`

    const pasted = state.update({ changes: { from: doc.length, insert: text }, selection: { anchor: doc.length + text.length }, userEvent }).state

    expect(pasted.doc.toString()).toBe(`${doc}${stored('b', 'b')} ${stored('a', 'a')} ${stored('c', 'c')}`)
    expect(pasted.selection.main.head).toBe(pasted.doc.length)
    expect(undoOnce(pasted).doc.toString()).toBe(doc)
  })

  it('gives new ids in a Dez clipboard paste with section markers', () => {
    const doc = `${stored('a', 'a')}\n`
    const state = historyState(doc)

    const pasted = state.update(clipboardPasteTransaction(state, `note\n<dez:pill type="agent"/>\n${stored('b', 'a')}`)).state

    expect(pasted.doc.toString()).toBe(`${doc}note\n${SECTION_SEP}\n${stored('b', 'b')}`)
    expect(pasted.field(sectionsField).map((section) => section.role)).toEqual(['user', 'agent'])
    expect(undoOnce(pasted).doc.toString()).toBe(doc)
  })

  it('gives a pasted clip a new id where it clashes, and its pasted mentions too, in one undo step', () => {
    const clip = (id: string) => mediaTagText({ kind: 'video', id, type: 'video/mp4', src: null, url: 'https://cdn.example/clip', expires: null, fetchUrl: null, fetchExpires: null, other: [] })
    const doc = `${stored('a', 'a')}\n`
    const state = historyState(doc)

    // The paste holds no image reference, and its tag ends at the caret.
    const pasted = state.update(clipboardPasteTransaction(state, `Make @a longer.\n<dez:pill type="agent"/>\n${clip('a')}`)).state

    expect(pasted.doc.toString()).toBe(`${doc}Make @b longer.\n${SECTION_SEP}\n${clip('b')}`)
    expect(pasted.selection.main.head).toBe(pasted.doc.length)
    expect(undoOnce(pasted).doc.toString()).toBe(doc)
  })

  it.each(['input.type', 'move.drop'])('leaves the images of an %s as they are', (userEvent) => {
    const doc = `${stored('b')} ${stored('a', 'a')} `
    const state = historyState(doc)

    const moved = state.update({ changes: [{ from: 0, to: stored('b').length }, { from: doc.length, insert: stored('b') }], userEvent }).state

    expect(moved.doc.toString()).toBe(` ${stored('a', 'a')} ${stored('b')}`)
  })
})

describe('insertSavedFile', () => {
  const GENERATED = '/home/u/.config/dez/assets/generated'

  it('puts an image on a line of its own at the end, with the next id, as an edit that an undo takes back', () => {
    const doc = `${reference(1, 'a')}\nLook at this`
    const editor = createEditor(doc, doc.length)

    const id = insertSavedFile(editor.view, { path: `${GENERATED}/images/x.png`, kind: 'image', type: 'image/png' })

    expect(id).toBe('b')
    expect(editor.doc()).toBe(`${doc}\n${imageMarkdown(`${GENERATED}/images/x.png`, [{ key: 'id', value: 'b' }])}`)
    // The caret was at the end of the text: it stays there.
    expect(editor.view.state.selection.main.head).toBe(editor.doc().length)
    expect(undo(editor.view)).toBe(true)
    expect(editor.doc()).toBe(doc)
  })

  it('puts a clip in as a media tag, and leaves a caret that is at another place', () => {
    const doc = 'Look at this\n'
    const editor = createEditor(doc, 4)
    const src = `${GENERATED}/audio/x.wav`

    const id = insertSavedFile(editor.view, { path: src, kind: 'audio', type: 'audio/wav' })

    expect(id).toBe('a')
    expect(editor.doc()).toBe(doc + mediaTagText({ kind: 'audio', id: 'a', type: 'audio/wav', src, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }))
    expect(editor.view.state.selection.main).toMatchObject({ anchor: 4, head: 4 })
  })
})
