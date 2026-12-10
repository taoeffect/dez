import sbp from '@sbp/sbp'
import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState, StateEffect, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HIDDEN_IMAGE_PATH, hiddenImage, idImage, invokeBlock } from '../../model/chat/testing'
import { EDITOR_FONT_SIZE_DEFAULT } from '../../model/editorFontSize'
import { displayNames } from '../../model/providers/testing'
import { IMAGE_MAX_HEIGHT_PX, SECTION_SEP, encodePrompt, sectionsField } from '../thread/cmEditor'
import { setModelDisplayNamesEffect } from '../thread/modelChip'
import { editsAgentText } from './agentTextEdits'
import { assetTooltip, assetTooltipDelay, setAssetTooltip } from './assetOverlay'
import { deleteImage, deleteImageBang, deleteImageParen, imageRemovalRange, imageTooltipKey, markdownImages, renderedImages } from './images'
import { replyLock, setReplyLock } from './replyLock'
import { applyEdits, conversationEdits, createState as createThreadState, drawnAssetHeights, drawnAssetModels, joinSections, longConversation, placeOf, runCommand, sameAsNewState, stubEditorFontSize, withSectionModels } from './testing'

interface ConfirmCall {
  message: string
  answer: (confirmed: boolean) => void
}

interface DeleteCall {
  path: string
  finish: () => void
  fail: () => void
}

interface Toast {
  title?: string
  message: string
  variant?: string
}

const RED = '/home/u/.config/dez/assets/images/red.png'
const BLUE = '/home/u/.config/dez/assets/images/blue.jpg'
const red = `![](${RED})`
const blue = `![](${BLUE})`

let confirmCalls: ConfirmCall[] = []
let deleteCalls: DeleteCall[] = []
let toasts: Toast[] = []
let activeTabId = 'tab-1'

// Each prompt and each file delete waits until the test answers or ends it.
sbp('sbp/selectors/register', {
  'dez.ui/confirm' ({ message }: { message: string }): Promise<boolean> {
    return new Promise((resolve) => {
      confirmCalls.push({ message, answer: resolve })
    })
  },
  'dez.controller/images/delete' (path: string): Promise<void> {
    return new Promise((resolve, reject) => {
      deleteCalls.push({ path, finish: resolve, fail: () => reject(new Error('Permission denied')) })
    })
  },
  'dez.ui/toast' (_area: string, toast: Toast): void {
    toasts.push(toast)
  },
  'dez.model/tabs/activeId' (): string {
    return activeTabId
  },
})

beforeEach(() => {
  confirmCalls = []
  deleteCalls = []
  toasts = []
  activeTabId = 'tab-1'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function createState(doc: string, ...carets: number[]): EditorState {
  return EditorState.create({
    doc,
    selection: carets.length ? EditorSelection.create(carets.map((pos) => EditorSelection.cursor(pos))) : undefined,
    extensions: [markdownImages(), history(), EditorState.allowMultipleSelections.of(true)],
  })
}

/** The source of each image that the editor shows. */
function shown(state: EditorState): string[] {
  return renderedImages(state).map((image) => state.sliceDoc(image.from, image.to))
}

function type(state: EditorState, text: string): EditorState {
  const caret = state.selection.main.head
  return state.update({ changes: { from: caret, insert: text }, selection: { anchor: caret + text.length }, userEvent: 'input.type' }).state
}

function undoOnce(state: EditorState): EditorState {
  let next = state
  expect(undo({ state, dispatch: (tr) => { next = tr.state } })).toBe(true)
  return next
}

describe('renderedImages', () => {
  it('finds every image reference in the doc, at doc offsets', () => {
    const doc = ['intro', `look ${red} and ${blue}`, SECTION_SEP, red].join('\n')
    const state = createState(doc)
    expect(shown(state)).toEqual([red, blue, red])
    expect(renderedImages(state).map((image) => image.path)).toEqual([RED, BLUE, RED])
    expect(renderedImages(state)[0].from).toBe(doc.indexOf(red))
  })

  it('leaves broken references and other markdown images as text', () => {
    const state = createState([`![](${RED}`, `[](${RED})`, `![x](${RED})`, `![](<${RED})`, '![](https://example.com/a.png)'].join('\n'))
    expect(shown(state)).toEqual([])
  })

  it('leaves references on table row lines as text, but not on the lines around a table', () => {
    const doc = [red, `| ${red} | b |`, '|---|---|', `| ${blue} | d |`, '', blue].join('\n')
    const state = createState(doc)
    expect(renderedImages(state).map((image) => image.from)).toEqual([0, doc.lastIndexOf(blue)])
  })

  it('leaves references on a line with a pill marker as text', () => {
    const state = createState([`${encodePrompt('p1', 'body', false)} ${red}`, blue].join('\n'))
    expect(shown(state)).toEqual([blue])
  })

  // The report: references in a fence to files that are gone showed as
  // "Image not found" boxes.
  it('leaves a reference in code as text, and shows one in the next section after a fence that stays open', () => {
    const texts = [`\`\`\`\n${red}\n\`\`\`\n\`${red}\` ${blue}\n\n    ${red}`, `\`\`\`\n${red}`, blue]
    const doc = joinSections(texts)

    expect(renderedImages(createThreadState(texts, ['user', 'agent', 'user'])).map((image) => image.from)).toEqual([doc.indexOf(blue), doc.lastIndexOf(blue)])
  })

  it('follows edits to the doc', () => {
    const state = createState('a')
    expect(shown(state)).toEqual([])
    expect(shown(type(state, red))).toEqual([red])
  })

  // The references of a section are kept while its text stays, but the
  // rows of the tables and the block of a compaction still tell which of
  // them show.
  it.each([
    ['a long conversation', false],
    ['a compacted conversation', true],
  ])('has, after each edit of %s, the images of a new state', (_name, compacted) => {
    const { texts, roles } = longConversation({ compacted })

    applyEdits(createThreadState(texts, roles), conversationEdits(compacted), sameAsNewState(renderedImages))
  })

  // A line with a section separator is a line of Dez: nothing on it shows
  // in place. The references are kept by section, and the text of a
  // section does not tell that its end line now holds a separator.
  it('leaves a reference as text while a separator is on its line', () => {
    const texts = [`first\n${red}`, `${blue}\nlast`]
    const start = createThreadState(texts, ['user', 'agent'])
    const separator = placeOf(start, SECTION_SEP)
    const noBreakBefore = start.update({ changes: { from: separator - 1, to: separator } }).state
    const noBreakAfter = start.update({ changes: { from: separator + 1, to: separator + 2 } }).state
    const breakAgain = noBreakBefore.update({ changes: { from: separator - 1, insert: '\n' } }).state

    expect([shown(start), shown(noBreakBefore), shown(noBreakAfter), shown(breakAgain)]).toEqual([[red, blue], [blue], [red], [red, blue]])
  })
})

describe('Backspace after an image', () => {
  it('deletes only the `)`, so the source shows with the caret after the path', () => {
    const doc = `x ${red} y`
    const after = doc.indexOf(red) + red.length
    const { handled, state } = runCommand(createState(doc, after), deleteImageParen)
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe(`x ![](${RED} y`)
    expect(state.selection.main.head).toBe(after - 1)
    expect(shown(state)).toEqual([])
  })

  it('shows the image again when `)` is typed or the delete is undone', () => {
    const after = red.length
    const broken = runCommand(createState(red, after), deleteImageParen).state
    expect(shown(type(broken, ')'))).toEqual([red])
    const undone = undoOnce(broken)
    expect(undone.doc.toString()).toBe(red)
    expect(undone.selection.main.head).toBe(after)
    expect(shown(undone)).toEqual([red])
  })

  it('takes the image before the caret when two images touch', () => {
    const { state } = runCommand(createState(red + blue, red.length), deleteImageParen)
    expect(state.doc.toString()).toBe(red.slice(0, -1) + blue)
    expect(shown(state)).toEqual([blue])
  })

  it('leaves other Backspaces to the next commands', () => {
    // Not right after an image, a selection, many carets, an image on a
    // table row (shown as text, so the default Backspace deletes the `)`).
    const tableRow = `| ${red} |\n|---|`
    const cases = [
      createState(`${red} y`, red.length + 1),
      createState(red, 0),
      EditorState.create({ doc: red, selection: EditorSelection.single(0, red.length), extensions: markdownImages() }),
      createState(`${red}\n${red}`, red.length, red.length * 2 + 1),
      createState(tableRow, 2 + red.length),
    ]
    for (const state of cases) {
      expect(runCommand(state, deleteImageParen)).toEqual({ handled: false, state })
    }
  })
})

describe('Delete before an image', () => {
  it('deletes only the `!`, and typing `!` shows the image again', () => {
    const doc = `x ${red}`
    const before = doc.indexOf(red)
    const { handled, state } = runCommand(createState(doc, before), deleteImageBang)
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe(`x [](${RED})`)
    expect(state.selection.main.head).toBe(before)
    expect(shown(state)).toEqual([])
    expect(shown(type(state, '!'))).toEqual([red])
  })

  it('takes the image after the caret when two images touch', () => {
    const { state } = runCommand(createState(red + blue, red.length), deleteImageBang)
    expect(state.doc.toString()).toBe(red + blue.slice(1))
    expect(shown(state)).toEqual([red])
  })

  it('leaves other Deletes to the next commands', () => {
    // Not right before an image, a selection whose head is there, many carets.
    const cases = [
      createState(`x ${red}`, 0),
      createState(red, red.length),
      EditorState.create({ doc: red, selection: EditorSelection.single(red.length, 0), extensions: markdownImages() }),
      createState(`${red}\n${red}`, 0, red.length + 1),
    ]
    for (const state of cases) {
      expect(runCommand(state, deleteImageBang)).toEqual({ handled: false, state })
    }
  })
})

describe('imageRemovalRange', () => {
  /** The doc after the first shown image is taken out. */
  function removeImage(doc: string): string {
    const state = createState(doc)
    return state.update({ changes: imageRemovalRange(state.doc, renderedImages(state)[0]) }).state.doc.toString()
  }

  it('takes only the reference when its line has other text', () => {
    expect(removeImage(`look ${red} here`)).toBe('look  here')
    expect(removeImage(`${red}${blue}`)).toBe(blue)
  })

  it('takes the whole line of a reference that is alone on it (white space aside), with one line break', () => {
    expect(removeImage(['before', red, 'after'].join('\n'))).toBe('before\nafter')
    expect(removeImage(['before', `  ${red} `, 'after'].join('\n'))).toBe('before\nafter')
    expect(removeImage(['before', red].join('\n'))).toBe('before')
    expect(removeImage([red, 'after'].join('\n'))).toBe('after')
  })

  it('keeps the line breaks that frame a section separator', () => {
    expect(removeImage(['x', SECTION_SEP, red, 'more', SECTION_SEP, 'y'].join('\n'))).toBe(['x', SECTION_SEP, 'more', SECTION_SEP, 'y'].join('\n'))
    expect(removeImage(['x', SECTION_SEP, 'more', red, SECTION_SEP, 'y'].join('\n'))).toBe(['x', SECTION_SEP, 'more', SECTION_SEP, 'y'].join('\n'))
    // The only line of its section stays, as an empty line.
    expect(removeImage(['x', SECTION_SEP, red, SECTION_SEP, 'y'].join('\n'))).toBe(['x', SECTION_SEP, '', SECTION_SEP, 'y'].join('\n'))
    expect(removeImage([` ${red}`, SECTION_SEP, 'y'].join('\n'))).toBe(['', SECTION_SEP, 'y'].join('\n'))
    expect(removeImage(['x', SECTION_SEP, red].join('\n'))).toBe(['x', SECTION_SEP, ''].join('\n'))
    expect(removeImage(red)).toBe('')
  })
})

describe('deleteImage (the image trash)', () => {
  interface FakeEditor {
    view: EditorView
    doc: () => string
    edit: (spec: TransactionSpec) => void
    /** Stands for `view.setState` on a tab switch or a compaction. */
    replaceState: (next: EditorState) => void
    /** Each transaction that the view got. */
    transactions: Transaction[]
  }

  /** A view stand-in that `deleteImage` reads and dispatches to; its state
   *  is `createState(doc)`, or `doc` when that is a state. */
  function createEditor(doc: string | EditorState): FakeEditor {
    let state = typeof doc === 'string' ? createState(doc) : doc
    const transactions: Transaction[] = []
    const view = {
      get state() {
        return state
      },
      dispatch(spec: TransactionSpec) {
        const tr = state.update(spec)
        transactions.push(tr)
        state = tr.state
      },
      // The toast of the lock leaves fullscreen first (`showReplyLockToast`).
      dom: { contains: () => false },
    } as unknown as EditorView
    return {
      view,
      doc: () => state.doc.toString(),
      edit: (spec: TransactionSpec) => view.dispatch(spec),
      replaceState(next: EditorState) {
        state = next
      },
      transactions,
    }
  }

  async function nextDeleteCall(): Promise<DeleteCall> {
    await vi.waitFor(() => expect(deleteCalls).toHaveLength(1))
    return deleteCalls[0]
  }

  it('asks first; on "Yes" deletes the file, and then the reference with its line, in a step that undo skips', async () => {
    const editor = createEditor(['before', red, 'after'].join('\n'))
    editor.edit({ changes: { from: editor.doc().length, insert: '!' }, userEvent: 'input.type' })
    const done = deleteImage(editor.view, 'before\n'.length, RED)
    expect(confirmCalls.map((call) => call.message)).toEqual(['Are you sure you want to delete this image?'])
    confirmCalls[0].answer(true)
    const fileDelete = await nextDeleteCall()
    expect(fileDelete.path).toBe(RED)
    expect(editor.doc()).toBe(['before', red, 'after!'].join('\n'))
    fileDelete.finish()
    await done
    expect(editor.doc()).toBe('before\nafter!')

    // The undo takes back the typed `!`, not the delete.
    let undone = editor.view.state
    expect(undo({ state: undone, dispatch: (tr) => { undone = tr.state } })).toBe(true)
    expect(undone.doc.toString()).toBe('before\nafter')
  })

  it('removes a linked image, whose file stays, in its own step that undo takes back', async () => {
    const path = '/home/u/Pictures/cat.png'
    const linked = `![id=a](${path})`
    // A linked reference shows only in a user section.
    const editor = createEditor(EditorState.create({
      doc: ['before', linked, 'after'].join('\n'),
      extensions: [markdownImages(), history(), sectionsField.init(() => [{ id: 's0', role: 'user' }])],
    }))
    editor.edit({ changes: { from: editor.doc().length, insert: '!' }, userEvent: 'input.type' })
    const done = deleteImage(editor.view, 'before\n'.length, path)
    expect(confirmCalls.map((call) => call.message)).toEqual(['Are you sure you want to remove this image from the conversation? Its file stays where it is.'])
    confirmCalls[0].answer(true)
    await done
    expect(deleteCalls).toEqual([])
    expect(editor.doc()).toBe('before\nafter!')

    const undone = undoOnce(editor.view.state)
    expect(undone.doc.toString()).toBe(['before', linked, 'after!'].join('\n'))
    expect(shown(undone)).toEqual([linked])
    expect(undoOnce(undone).doc.toString()).toBe(['before', linked, 'after'].join('\n'))
  })

  // The edited flag of the tab (agentTextEdits.ts).
  it('makes the delete of an image of a reply a change of the reply by the user', async () => {
    const editor = createEditor(createThreadState(['ask', ['before', red, 'after'].join('\n')], ['user', 'agent']))
    const done = deleteImage(editor.view, editor.doc().indexOf(red), RED)
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done

    expect(editor.doc()).toBe(joinSections(['ask', 'before\nafter']))
    expect(editor.transactions.some(editsAgentText)).toBe(true)
  })

  it('takes a hidden image out with the blank line that went out of view with it, so that the text keeps its look', async () => {
    const invoke = invokeBlock('j-aaaa')
    const hidden = hiddenImage('j-aaaa')
    const editor = createEditor(createThreadState(['ask', [invoke, '', hidden, '', 'Done.'].join('\n')], ['user', 'agent']))
    const done = deleteImage(editor.view, editor.doc().indexOf(hidden), HIDDEN_IMAGE_PATH)
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done
    expect(editor.doc()).toBe(joinSections(['ask', [invoke, '', 'Done.'].join('\n')]))
  })

  it('changes nothing on "No", or when the file delete fails', async () => {
    const doc = `a ${red} b`
    const editor = createEditor(doc)
    const refused = deleteImage(editor.view, 2, RED)
    confirmCalls[0].answer(false)
    await refused
    expect(deleteCalls).toEqual([])
    expect(editor.doc()).toBe(doc)

    const failed = deleteImage(editor.view, 2, RED)
    confirmCalls[1].answer(true)
    ;(await nextDeleteCall()).fail()
    await failed
    expect(editor.doc()).toBe(doc)
    expect(toasts).toEqual([])
  })

  it('takes only the reference whose trash was pressed, when two show the same file', async () => {
    const editor = createEditor(`${red}\n${red} b`)
    const done = deleteImage(editor.view, red.length + 1, RED)
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done
    expect(editor.doc()).toBe(`${red}\n b`)
  })

  it('follows the reference through the edits made while the prompt is open', async () => {
    const editor = createEditor(['before', red, 'after'].join('\n'))
    const done = deleteImage(editor.view, 'before\n'.length, RED)
    editor.edit({ changes: [{ from: 0, insert: 'new\n' }, { from: editor.doc().length, insert: ' streamed' }] })
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done
    expect(editor.doc()).toBe('new\nbefore\nafter streamed')
  })

  it('finds the reference again by its path and id in a new state of the same tab', async () => {
    const redA = `![id=a](${RED})`
    const redB = `![id=b](${RED})`
    const doc = [redA, redB, 'after'].join('\n')
    // The state of the tab after a switch to another tab and back: the
    // store got the end of the reply and a new user section meanwhile.
    const rebuilt = `${doc} streamed\n${SECTION_SEP}\n`
    for (const rebuildDuringFileDelete of [false, true]) {
      confirmCalls = []
      deleteCalls = []
      const editor = createEditor(doc)
      const done = deleteImage(editor.view, redA.length + 1, RED)
      if (!rebuildDuringFileDelete) editor.replaceState(createState(rebuilt))
      confirmCalls[0].answer(true)
      const fileDelete = await nextDeleteCall()
      expect(fileDelete.path).toBe(RED)
      if (rebuildDuringFileDelete) editor.replaceState(createState(rebuilt))
      fileDelete.finish()
      await done
      expect(editor.doc()).toBe(`${redA}\nafter streamed\n${SECTION_SEP}\n`)
      expect(toasts).toEqual([])
    }
  })

  it('deletes no file, and says so, when the reference is gone before the answer', async () => {
    const doc = `a ${red}`
    const changes: Array<(editor: FakeEditor) => void> = [
      // Its source shows: the `)` was deleted.
      (editor) => editor.edit({ changes: { from: doc.length - 1, to: doc.length } }),
      // The tab changed while the view still holds its state.
      () => { activeTabId = 'tab-2' },
      // A new state with no shown reference to the file with the same id.
      (editor) => editor.replaceState(createState('a ')),
      // A new state in which two shown references have them (no id here).
      (editor) => editor.replaceState(createState(`${doc}\n${red}`)),
    ]
    for (const change of changes) {
      toasts = []
      const editor = createEditor(doc)
      const done = deleteImage(editor.view, 2, RED)
      change(editor)
      const docBeforeAnswer = editor.doc()
      confirmCalls.at(-1)?.answer(true)
      await done
      expect(deleteCalls).toEqual([])
      expect(editor.doc()).toBe(docBeforeAnswer)
      expect(toasts).toEqual([expect.objectContaining({ title: 'Image not deleted', variant: 'warning' })])
      activeTabId = 'tab-1'
    }
  })

  it('keeps the text of a reference that goes while its file is being deleted', async () => {
    const doc = `a ${red}`
    const editor = createEditor(doc)
    const done = deleteImage(editor.view, 2, RED)
    confirmCalls[0].answer(true)
    const fileDelete = await nextDeleteCall()
    editor.edit({ changes: { from: doc.length - 1, to: doc.length } })
    fileDelete.finish()
    await done
    expect(editor.doc()).toBe(doc.slice(0, -1))
  })

  it('deletes nothing while a reply runs, also one that starts while the prompt is open, and says so', async () => {
    vi.stubGlobal('document', { fullscreenElement: null })
    const doc = `a ${red}`
    for (const lockAt of ['the press', 'the answer'] as const) {
      confirmCalls = []
      toasts = []
      const editor = createEditor(createState(doc).update({ effects: StateEffect.appendConfig.of(replyLock(false)) }).state)
      if (lockAt === 'the press') setReplyLock(editor.view, true)
      const done = deleteImage(editor.view, 2, RED)
      if (lockAt === 'the answer') {
        setReplyLock(editor.view, true)
        confirmCalls[0].answer(true)
      }
      await done

      expect(confirmCalls, lockAt).toHaveLength(lockAt === 'the press' ? 0 : 1)
      expect(deleteCalls, lockAt).toEqual([])
      expect(editor.doc(), lockAt).toBe(doc)
      expect(toasts, lockAt).toEqual([expect.objectContaining({ title: 'Image not deleted', variant: 'warning' })])
    }
  })
})

describe('image overlay tooltips', () => {
  const redA = `![id=a](${RED})`
  const blueB = `![id=b](${BLUE})`

  /** The state with the tooltip of an overlay item of the shown image
   *  `index`, as the hover shows it. */
  function hover(state: EditorState, index: number): EditorState {
    const { from } = renderedImages(state)[index]
    const tooltip = { pos: from, create: () => ({ dom: {} as HTMLElement }) }
    return state.update({ effects: setAssetTooltip.of({ from, key: imageTooltipKey(state, from)!, keyAt: imageTooltipKey, tooltip }) }).state
  }

  function edit(state: EditorState, spec: TransactionSpec): EditorState {
    return state.update(spec).state
  }

  it('follows its image through edits around it, and keeps its tooltip view', () => {
    const doc = `x ${redA}\n${blueB}`
    const state = hover(createState(doc), 1)
    const shownTooltip = assetTooltip(state)?.tooltip
    // Text before the image (also right at its start), and a stream after it.
    const next = edit(state, { changes: [{ from: 0, insert: 'new ' }, { from: doc.indexOf(blueB), insert: 'y' }, { from: doc.length, insert: ' streamed' }] })
    const from = next.doc.toString().indexOf(blueB)
    expect(assetTooltip(next)).toMatchObject({ from, key: JSON.stringify([BLUE, 'b']), tooltip: { pos: from } })
    expect(assetTooltip(next)?.tooltip.create).toBe(shownTooltip?.create)
    expect(assetTooltip(edit(next, { selection: { anchor: 0 } }))).toBe(assetTooltip(next))
  })

  it('goes when its image changes or goes', () => {
    const doc = `x ${redA} y`
    const from = doc.indexOf(redA)
    const to = from + redA.length
    const state = hover(createState(doc, to), 0)
    const changed = [
      // Backspace after the image: its source shows.
      runCommand(state, deleteImageParen).state,
      // Another id, another file, and no reference.
      edit(state, { changes: { from: to - 2, to: to - 1, insert: 'c' } }),
      edit(state, { changes: { from, to, insert: `![id=a](${BLUE})` } }),
      edit(state, { changes: { from, to } }),
    ]
    for (const next of changed) expect(assetTooltip(next)).toBeNull()
  })

  it('hides on the hide effect, and never shows away from its image', () => {
    const state = hover(createState(redA), 0)
    expect(assetTooltip(state)).not.toBeNull()
    expect(assetTooltip(edit(state, { effects: setAssetTooltip.of(null) }))).toBeNull()
    const tooltip = { pos: 1, create: () => ({ dom: {} as HTMLElement }) }
    const wrongPlace = edit(createState(` ${redA}`), { effects: setAssetTooltip.of({ from: 0, key: JSON.stringify([RED, 'a']), keyAt: imageTooltipKey, tooltip }) })
    expect(assetTooltip(wrongPlace)).toBeNull()
  })

  it('waits the hover time, except right after the pointer left a shown tooltip', () => {
    expect(assetTooltipDelay(1000, -Infinity)).toBe(300)
    expect(assetTooltipDelay(1000, 800)).toBe(0)
    expect(assetTooltipDelay(1000, 700)).toBe(300)
  })
})

describe('the model label of an image', () => {
  const ALPHA = { providerId: 'mock', modelId: 'alpha' }
  const BETA = { providerId: 'mock', modelId: 'beta' }
  const PAINT = { providerId: 'studio', modelId: 'paint' }
  const NAMES = displayNames({ 'mock/alpha': 'Alpha One', 'mock/beta': 'Beta Two' })

  it('names the model of its mark, else the model of its own reply, and no model for an image of the user', () => {
    const texts = [`ask ${idImage(RED, 'a')}`, idImage(RED, 'b'), `more ${idImage(BLUE, 'c', false, PAINT)}`, `${idImage(BLUE, 'd')}\n${idImage(BLUE, 'e', false, PAINT)}`]
    const state = withSectionModels(createThreadState(texts, ['user', 'agent', 'user', 'agent']), [undefined, ALPHA, undefined, BETA])

    expect(drawnAssetModels(state)).toStrictEqual([['a', null], ['b', 'alpha'], ['c', 'paint'], ['d', 'beta'], ['e', 'paint']])
  })

  // The label changes in place (`ImageWidget.updateDOM`): the image does
  // not load again.
  it('changes when the names come in or the reply gets another model, and the images stay the same', () => {
    const state = withSectionModels(createThreadState(['ask', idImage(RED, 'a')], ['user', 'agent']), [undefined, ALPHA])
    const named = state.update({ effects: setModelDisplayNamesEffect.of(NAMES) }).state
    const changed = withSectionModels(named, [undefined, BETA])

    expect([state, named, changed].map(drawnAssetModels)).toStrictEqual([[['a', 'alpha']], [['a', 'Alpha One']], [['a', 'Beta Two']]])
    expect(renderedImages(named)).toBe(renderedImages(state))
    expect(renderedImages(changed)).toBe(renderedImages(state))
  })
})

// CodeMirror draws the lines near the view by the heights that it has for
// the lines. With one text line for each image that it has not drawn, it
// draws a screen of text lines of images, which all load.
describe('the height of an image that was not drawn yet', () => {
  const images = createThreadState([`${idImage(RED, 'a')}\n${idImage(BLUE, 'b')}`], ['user'])

  it('is the max height of an image, at the editor font size', () => {
    stubEditorFontSize(EDITOR_FONT_SIZE_DEFAULT)
    expect(drawnAssetHeights(images)).toStrictEqual([['a', IMAGE_MAX_HEIGHT_PX], ['b', IMAGE_MAX_HEIGHT_PX]])

    stubEditorFontSize(2 * EDITOR_FONT_SIZE_DEFAULT)
    expect(drawnAssetHeights(images)).toStrictEqual([['a', 2 * IMAGE_MAX_HEIGHT_PX], ['b', 2 * IMAGE_MAX_HEIGHT_PX]])
  })
})
