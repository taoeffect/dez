import sbp from '@sbp/sbp'
import { undo } from '@codemirror/commands'
import { StateEffect, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { idImage } from '../../model/chat/testing'
import type { Role } from '../../model/chat/types'
import { PILL_CLOSE, encodePrompt, serializeSelectionForClipboard, type PillMetadata } from '../thread/cmEditor'
import { filePasteAndDrop } from './imageInsert'
import { pasteMentions, recordCopy } from './mentionPaste'
import { shownMentions } from './mentions'
import { replyLock } from './replyLock'
import { CHIP, createState, joinSections } from './testing'

interface ConfirmCall {
  message: string
  answer: (confirmed: boolean) => void
}

let confirmCalls: ConfirmCall[] = []
let toasts: { title?: string }[] = []

// Each prompt waits until the test answers it.
sbp('sbp/selectors/register', {
  'dez.ui/confirm' ({ message }: { message: string }): Promise<boolean> {
    return new Promise((resolve) => {
      confirmCalls.push({ message, answer: resolve })
    })
  },
  'dez.ui/toast' (_area: string, toast: { title?: string }): void {
    toasts.push(toast)
  },
  'dez.model/tabs/activeId' (): string {
    return 'tab-2'
  },
})

const image = (name: string) => `/home/u/.config/dez/assets/images/${name}.png`
const DUCK = image('duck')
const CAT = image('cat')

/** The clipboard text of a copy of `copied`, the end of a user section of
 *  the conversation `conv-1` whose image `@a` is `DUCK`, after a record of
 *  that copy. */
function copy(copied: string): string {
  const texts = [`${idImage(DUCK, 'a')}\n${copied}`]
  const end = joinSections(texts).length
  const state = createState(texts, ['user'], [[end - copied.length, end]])
  const text = serializeSelectionForClipboard(state)
  recordCopy(state, text, 'conv-1')
  return text
}

/** The state of the editor for `texts`, one section each, with the
 *  selection `selection` (a caret, by default at the doc end, or an anchor
 *  and a head), the prompt pill metadata `pills`, and the paste rules. */
function pasteState(texts: string[], roles: Role[], selection: number | [number, number] = joinSections(texts).length, pills: Record<string, PillMetadata> = {}): EditorState {
  return createState(texts, roles, [selection], pills).update({ effects: StateEffect.appendConfig.of(filePasteAndDrop()) }).state
}

/** A view stand-in for the tab of the conversation `conv-2`. */
function createEditor(texts: string[], roles: Role[] = texts.map(() => 'user'), selection?: number | [number, number], pills?: Record<string, PillMetadata>) {
  let state = pasteState(texts, roles, selection, pills)
  const view = {
    get state() {
      return state
    },
    dispatch(...specs: TransactionSpec[]) {
      state = state.update(...specs).state
    },
    hasFocus: false,
    dom: { contains: () => false },
  } as unknown as EditorView
  return {
    view,
    doc: () => state.doc.toString(),
    caret: () => state.selection.main.head,
    undo: () => undo(view),
    /** Stands for `view.setState` on a tab switch or a compaction. */
    replaceState(next: EditorState) {
      state = next
    },
  }
}

/** Answers the open prompt, and waits for the paste that follows. */
async function answer(confirmed: boolean): Promise<void> {
  expect(confirmCalls).toHaveLength(1)
  confirmCalls[0].answer(confirmed)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  confirmCalls = []
  toasts = []
  // A copy with no mention clears the record of the test before.
  copy('no names')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pasteMentions', () => {
  it('on Yes, puts a copy of a missing image at the top of the paste with a free id, and the mention follows; one undo takes it all back', async () => {
    const text = copy('Make @a blue')
    const before = `${idImage(CAT, 'a')}\nNote: `
    const editor = createEditor([before])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    expect(editor.doc()).toBe(before)
    expect(confirmCalls[0].message).toBe('The pasted text names an asset of another conversation. Add it at the top of the paste, '
      + 'and change the names in the text to fit this conversation? Choose No to paste the text as it is.')
    await answer(true)

    expect(editor.doc()).toBe(`${idImage(CAT, 'a')}\n${idImage(DUCK, 'b')}\nNote: Make @b blue`)
    expect(editor.caret()).toBe(editor.doc().length)
    expect(editor.undo()).toBe(true)
    expect(editor.doc()).toBe(before)
  })

  it('on Yes, gives a mention the id of the same image in this conversation, and puts no copy in', async () => {
    const text = copy('Make @a blue')
    const editor = createEditor([`${idImage(CAT, 'a')}\n${idImage(DUCK, 'b')}\n`])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    expect(confirmCalls[0].message).toBe('This conversation has the assets that the pasted text names, under other ids. '
      + 'Change the names in the text to these ids? Choose No to paste the text as it is.')
    await answer(true)

    expect(editor.doc()).toBe(`${idImage(CAT, 'a')}\n${idImage(DUCK, 'b')}\nMake @b blue`)
  })

  it('on No, pastes the text as it is', async () => {
    const text = copy('Make @a blue')
    const editor = createEditor([`${idImage(CAT, 'a')}\n`])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    await answer(false)

    expect(editor.doc()).toBe(`${idImage(CAT, 'a')}\nMake @a blue`)
    expect(editor.caret()).toBe(editor.doc().length)
  })

  it('leaves to the plain paste a paste with nothing to change, in the same conversation, or of another text', () => {
    const text = copy('Make @a blue')
    const editor = createEditor([`${idImage(DUCK, 'a')}\n`])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(false)
    expect(pasteMentions(createEditor([`${idImage(CAT, 'a')}\n`]).view, text, 'conv-1')).toBe(false)
    expect(pasteMentions(createEditor([`${idImage(CAT, 'a')}\n`]).view, 'Make @a red', 'conv-2')).toBe(false)
    expect(confirmCalls).toHaveLength(0)
  })

  it('leaves to the plain paste a paste right after a tool call chip, which the copies would split', () => {
    const text = copy('Make @a blue')
    const texts = ['Hi', `Done:\n${CHIP}`]

    expect(pasteMentions(createEditor(texts, ['user', 'agent']).view, text, 'conv-2')).toBe(false)
    expect(pasteMentions(createEditor(texts, ['user', 'agent'], joinSections(texts).length - CHIP.length).view, text, 'conv-2')).toBe(true)
  })

  describe('at an expanded prompt pill', () => {
    const EXPANDED: PillMetadata = { promptId: null, name: 'Style', expanded: true }
    const BEFORE_PROMPT = 'The pasted text names an asset of another conversation. Add it before the prompt'
    const AS_NO = 'Choose No to paste the text as it is.'

    it('on Yes, puts the copy on a line before the pill for a paste on a later line of its body, and the pasted mention names the copy; one undo takes it all back', async () => {
      const text = copy('Make @a blue')
      const before = `${idImage(CAT, 'a')}\nUse ${encodePrompt('p1', 'line one\nline two: ', false)} now`
      const editor = createEditor([before], ['user'], before.indexOf(PILL_CLOSE), { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      expect(editor.doc()).toBe(before)
      expect(confirmCalls[0].message).toBe(`${BEFORE_PROMPT}, and change the names in the text to fit this conversation? ${AS_NO}`)
      await answer(true)

      const after = `${idImage(CAT, 'a')}\n${idImage(DUCK, 'b')}\nUse ${encodePrompt('p1', 'line one\nline two: Make @b blue', false)} now`
      expect(editor.doc()).toBe(after)
      expect(editor.caret()).toBe(after.indexOf(PILL_CLOSE))
      // The mention in the body has its chip.
      const mention = after.indexOf('@b')
      expect(shownMentions(editor.view.state)).toEqual([{ from: mention, to: mention + 2, id: 'b', kind: 'image' }])
      expect(editor.undo()).toBe(true)
      expect(editor.doc()).toBe(before)
    })

    it('on No, pastes the text as it is into the body', async () => {
      const text = copy('Make @a blue')
      const before = `Use ${encodePrompt('p1', 'line one\nline two: ', false)} now`
      const editor = createEditor([before], ['user'], before.indexOf(PILL_CLOSE), { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      await answer(false)

      expect(editor.doc()).toBe(`Use ${encodePrompt('p1', 'line one\nline two: Make @a blue', false)} now`)
    })

    it('puts the copy on the line before the pill for a paste on the first line of its body', async () => {
      const text = copy('Make @a blue')
      const pill = encodePrompt('p1', 'line one\nline two', false)
      const editor = createEditor([`Use ${pill}`], ['user'], 'Use '.length + pill.indexOf('line one'), { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      expect(confirmCalls[0].message).toBe(`${BEFORE_PROMPT}? ${AS_NO}`)
      await answer(true)

      expect(editor.doc()).toBe(`${idImage(DUCK, 'a')}\nUse ${encodePrompt('p1', 'Make @a blueline one\nline two', false)}`)
    })

    it('puts the copy before the pill for a paste after its close, on a later line of its body', async () => {
      const text = copy('Make @a blue')
      const pill = encodePrompt('p1', 'line one\nline two', false)
      const editor = createEditor([`Hi\nUse ${pill} `], ['user'], undefined, { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      expect(confirmCalls[0].message).toBe(`${BEFORE_PROMPT}? ${AS_NO}`)
      await answer(true)

      expect(editor.doc()).toBe(`Hi\n${idImage(DUCK, 'a')}\nUse ${pill} Make @a blue`)
    })

    it('puts the copy before the first of two expanded pills that share a line', async () => {
      const text = copy('Make @a blue')
      const first = encodePrompt('p1', 'one\ntwo', false)
      const before = `Hi\n${first} and ${encodePrompt('p2', 'three\nfour ', false)}`
      const editor = createEditor([before], ['user'], before.length - PILL_CLOSE.length, { p1: EXPANDED, p2: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      await answer(true)

      expect(editor.doc()).toBe(`Hi\n${idImage(DUCK, 'a')}\n${first} and ${encodePrompt('p2', 'three\nfour Make @a blue', false)}`)
    })

    it('replaces a selection in the body of the pill, with the copy before the pill', async () => {
      const text = copy('Make @a blue')
      const before = `Use ${encodePrompt('p1', 'line one\nline two', false)}`
      const two = before.indexOf('two')
      const editor = createEditor([before], ['user'], [two, two + 'two'.length], { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      await answer(true)

      expect(editor.doc()).toBe(`${idImage(DUCK, 'a')}\nUse ${encodePrompt('p1', 'line one\nline Make @a blue', false)}`)
    })

    it('keeps the pill, with the copy before it, for a paste over a selection from the end of its body to after it', async () => {
      const text = copy('Make @a blue')
      const pill = encodePrompt('p1', 'line one\nline two', false)
      const before = `Hi\nUse ${pill} now`
      const editor = createEditor([before], ['user'], [before.indexOf(PILL_CLOSE), before.length], { p1: EXPANDED })

      expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
      await answer(true)

      // The plain paste alone deletes the close marker of the pill, and the
      // editor puts it back before the pasted text (`unwrapBrokenPills`).
      const after = `Hi\n${idImage(DUCK, 'a')}\nUse ${pill}Make @a blue`
      expect(editor.doc()).toBe(after)
      const mention = after.indexOf('@a')
      expect(shownMentions(editor.view.state)).toEqual([{ from: mention, to: mention + 2, id: 'a', kind: 'image' }])
    })

    it('says "at the top of the paste" for a paste before a pill, on the line where the pill starts', () => {
      const text = copy('Make @a blue')
      const pill = encodePrompt('p1', 'line one\nline two', false)

      expect(pasteMentions(createEditor([` ${pill}`], ['user'], 0, { p1: EXPANDED }).view, text, 'conv-2')).toBe(true)
      expect(confirmCalls[0].message).toBe(`The pasted text names an asset of another conversation. Add it at the top of the paste? ${AS_NO}`)
    })
  })

  it('pastes at the place that the edits made while the prompt was open moved', async () => {
    const text = copy('Make @a blue')
    const editor = createEditor(['Note: '])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    editor.view.dispatch({ changes: { from: 0, insert: 'Hi\n' } })
    await answer(true)

    expect(editor.doc()).toBe(`Hi\n${idImage(DUCK, 'a')}\nNote: Make @a blue`)
  })

  it('pastes nothing in a rebuilt state, and a toast tells it', async () => {
    const text = copy('Make @a blue')
    const editor = createEditor(['Note: '])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    editor.replaceState(pasteState(['Note: '], ['user']))
    await answer(true)

    expect(editor.doc()).toBe('Note: ')
    expect(toasts.map((toast) => toast.title)).toStrictEqual(['Text not pasted'])
  })

  it('pastes nothing when a reply started while the prompt was open, and a toast tells it', async () => {
    const text = copy('Make @a blue')
    const editor = createEditor(['Note: '])

    expect(pasteMentions(editor.view, text, 'conv-2')).toBe(true)
    // The toast of the lock leaves fullscreen first, which reads `document`.
    vi.stubGlobal('document', { fullscreenElement: null })
    editor.view.dispatch({ effects: StateEffect.appendConfig.of(replyLock(true)) })
    await answer(true)

    expect(editor.doc()).toBe('Note: ')
    expect(toasts.map((toast) => toast.title)).toStrictEqual(['Text not pasted'])
  })
})
