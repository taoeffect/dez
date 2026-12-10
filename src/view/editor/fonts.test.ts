import sbp from '@sbp/sbp'
import { undo } from '@codemirror/commands'
import type { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compactionBlockText } from '../../model/chat/compaction'
import type { Role } from '../../model/chat/types'
import { compactionChipData } from './compactionChip'
import { deleteFont, renderedFonts, shippedFontName, shownFontAt } from './fonts'
import { applyEdits, conversationEdits, createState, FONT_SRC, fontTag, joinSections, keptFont, longConversation, placeOf, runCommand, sameAsNewState } from './testing'

interface ConfirmCall {
  message: string
  answer: (confirmed: boolean) => void
}

interface DeleteCall {
  src: string
  finish: () => void
  fail: () => void
}

interface Toast {
  title?: string
  message: string
  variant?: string
}

const COMPACTION = { count: 1, lastId: 'b', pictures: [] }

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
  'dez.controller/fonts/delete' (src: string): Promise<void> {
    return new Promise((resolve, reject) => {
      deleteCalls.push({ src, finish: resolve, fail: () => reject(new Error('Permission denied')) })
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

describe('renderedFonts', () => {
  it('shows a tag on a line of its own as a card, but not a tag in code or in a line of text', () => {
    const state = createState([[fontTag('a'), '```', fontTag('b'), '```', `Text ${fontTag('c')}`].join('\n'), fontTag('d')], ['user', 'agent'])

    expect(renderedFonts(state).map((tag) => tag.id)).toEqual(['a', 'd'])
    expect(shownFontAt(state, placeOf(state, fontTag('d')))).toEqual({ id: 'd', type: 'font/ttf', src: FONT_SRC, name: 'Foco Bold', other: [] })
  })

  it('draws no card for a font of the compaction block: the assets chip of the compaction shows it', () => {
    const block = compactionBlockText(COMPACTION, ['Notes.', '', keptFont('a')].join('\n'))
    const state = createState([`${block}\n${fontTag('b')}`], ['agent'])

    expect(renderedFonts(state).map((tag) => tag.id)).toEqual(['a', 'b'])
    expect(shownFontAt(state, placeOf(state, keptFont('a')))).toBeNull()
    expect(shownFontAt(state, placeOf(state, fontTag('b')))?.id).toBe('b')
    expect(compactionChipData(state)?.assets.map((asset) => asset.kind === 'font' ? [asset.kind, asset.tag.id, asset.tag.src] : [asset.kind])).toEqual([['font', 'a', FONT_SRC]])
  })

  // The texts of `longConversation` with fonts: a kept font in the notes of
  // the compaction, a font after the first line of each other section, and
  // a font in code at the end of each message of the user.
  function withFonts({ texts, roles }: { texts: string[], roles: Role[] }): { texts: string[], roles: Role[] } {
    let count = 0
    const nextId = (): string => `f${String.fromCharCode(97 + count++)}`
    return {
      texts: texts.map((text, index) => {
        if (text.includes('Notes of the compaction.')) return text.replace('Notes of the compaction.', `Notes of the compaction.\n${keptFont(nextId())}`)
        const lineEnd = text.indexOf('\n')
        const withFont = lineEnd < 0 ? `${text}\n${fontTag(nextId())}` : `${text.slice(0, lineEnd)}\n${fontTag(nextId())}${text.slice(lineEnd)}`
        return roles[index] === 'user' ? `${withFont}\n\`\`\`\n${fontTag(nextId())}\n\`\`\`` : withFont
      }),
      roles,
    }
  }

  it.each([false, true])('follows each kind of change as a new state does (compacted: %s)', (compacted) => {
    const { texts, roles } = withFonts(longConversation({ compacted }))
    const shown = (state: EditorState) => renderedFonts(state).map((tag) => [tag.from, tag.to, tag.id, shownFontAt(state, tag.from)])

    // One card or kept font for each section; the fonts in code are text.
    expect(shown(createState(texts, roles))).toHaveLength(roles.length)
    applyEdits(createState(texts, roles), conversationEdits(compacted), sameAsNewState(shown))
  })
})

describe('deleteFont (the font trash)', () => {
  interface FakeEditor {
    view: EditorView
    doc: () => string
    edit: (spec: TransactionSpec) => void
    /** Stands for `view.setState` on a tab switch or a compaction. */
    replaceState: (next: EditorState) => void
  }

  /** A view stand-in that `deleteFont` reads and dispatches to, with the
   *  state `state`. */
  function createEditor(start: EditorState): FakeEditor {
    let state = start
    const view = {
      get state() {
        return state
      },
      dispatch(spec: TransactionSpec | Transaction) {
        state = state.update(spec as TransactionSpec).state
      },
    } as unknown as EditorView
    return {
      view,
      doc: () => state.doc.toString(),
      edit: (spec: TransactionSpec) => view.dispatch(spec),
      replaceState(next: EditorState) {
        state = next
      },
    }
  }

  function userState(text: string): EditorState {
    return createState([text], ['user'])
  }

  async function nextDeleteCall(): Promise<DeleteCall> {
    await vi.waitFor(() => expect(deleteCalls).toHaveLength(1))
    return deleteCalls[0]
  }

  it('asks first; on "Yes" deletes the file, and then the tag with its line, in a step that undo skips', async () => {
    const editor = createEditor(userState(['before', fontTag('a'), 'after'].join('\n')))
    editor.edit({ changes: { from: editor.doc().length, insert: '!' }, userEvent: 'input.type' })
    const done = deleteFont(editor.view, 'before\n'.length, FONT_SRC)
    expect(confirmCalls.map((call) => call.message)).toEqual(['Are you sure you want to delete this font?'])
    confirmCalls[0].answer(true)
    const fileDelete = await nextDeleteCall()
    expect(fileDelete.src).toBe(FONT_SRC)
    expect(editor.doc()).toBe(['before', fontTag('a'), 'after!'].join('\n'))
    fileDelete.finish()
    await done
    expect(editor.doc()).toBe('before\nafter!')

    // The undo takes back the typed `!`, not the delete.
    expect(runCommand(editor.view.state, undo).state.doc.toString()).toBe('before\nafter')
  })

  it('removes a font with no file (no `src`) with no file delete', async () => {
    const editor = createEditor(userState(['before', fontTag('a', null), 'after'].join('\n')))
    const done = deleteFont(editor.view, 'before\n'.length, null)
    confirmCalls[0].answer(true)
    await done
    expect(deleteCalls).toEqual([])
    expect(editor.doc()).toBe('before\nafter')
  })

  it('takes a font of the compaction block out with the blank line that went with it', async () => {
    const notes = ['Notes.', '', keptFont('a'), '', 'More notes.']
    const editor = createEditor(createState([compactionBlockText(COMPACTION, notes.join('\n')), 'Next.'], ['agent', 'user']))
    const done = deleteFont(editor.view, editor.doc().indexOf(keptFont('a')), FONT_SRC)
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done
    expect(editor.doc()).toBe(joinSections([compactionBlockText(COMPACTION, ['Notes.', '', 'More notes.'].join('\n')), 'Next.']))
  })

  it('changes nothing on "No", or when the file delete fails', async () => {
    const doc = ['before', fontTag('a'), 'after'].join('\n')
    const editor = createEditor(userState(doc))
    const refused = deleteFont(editor.view, 'before\n'.length, FONT_SRC)
    confirmCalls[0].answer(false)
    await refused
    expect(deleteCalls).toEqual([])
    expect(editor.doc()).toBe(doc)

    const failed = deleteFont(editor.view, 'before\n'.length, FONT_SRC)
    confirmCalls[1].answer(true)
    ;(await nextDeleteCall()).fail()
    await failed
    expect(editor.doc()).toBe(doc)
    expect(toasts).toEqual([])
  })

  it('follows the tag through the edits made while the prompt is open', async () => {
    const editor = createEditor(userState(['before', fontTag('a'), 'after'].join('\n')))
    const done = deleteFont(editor.view, 'before\n'.length, FONT_SRC)
    editor.edit({ changes: [{ from: 0, insert: 'new\n' }, { from: editor.doc().length, insert: ' typed' }] })
    confirmCalls[0].answer(true)
    ;(await nextDeleteCall()).finish()
    await done
    expect(editor.doc()).toBe('new\nbefore\nafter typed')
  })

  it('deletes no file, and says so, when the tag is gone before the answer', async () => {
    const doc = ['before', fontTag('a')].join('\n')
    const changes: Array<(editor: FakeEditor) => void> = [
      // Its text shows: the `>` was deleted.
      (editor) => editor.edit({ changes: { from: doc.length - 1, to: doc.length } }),
      // The tab changed while the view still holds its state.
      () => { activeTabId = 'tab-2' },
      // A new state with no tag of the font.
      (editor) => editor.replaceState(userState('before')),
      // A new state in which two tags have the id and the file.
      (editor) => editor.replaceState(userState(`${doc}\n${fontTag('a')}`)),
    ]
    for (const change of changes) {
      toasts = []
      const editor = createEditor(userState(doc))
      const done = deleteFont(editor.view, 'before\n'.length, FONT_SRC)
      change(editor)
      const docBeforeAnswer = editor.doc()
      confirmCalls.at(-1)?.answer(true)
      await done
      expect(deleteCalls).toEqual([])
      expect(editor.doc()).toBe(docBeforeAnswer)
      expect(toasts).toEqual([expect.objectContaining({ title: 'Font not deleted', variant: 'warning' })])
      activeTabId = 'tab-1'
    }
  })
})

describe('shippedFontName', () => {
  it('adds the style to the family, but not "Regular": a light or a black face is a family of its own', () => {
    expect(shippedFontName('Noto Sans', 'Regular')).toBe('Noto Sans')
    expect(shippedFontName('Noto Sans', 'Bold')).toBe('Noto Sans Bold')
    expect(shippedFontName('Noto Sans Light', 'Regular')).toBe('Noto Sans Light')
    expect(shippedFontName('Noto Sans ExtraCondensed', 'Bold')).toBe('Noto Sans ExtraCondensed Bold')
  })
})
