import { describe, expect, it } from 'vitest'
import { compactionBlockText, compactionTagText } from '../chat/compaction'
import { compactionNotesText, markText } from '../chat/compactionNotes'
import { fontTagText } from '../chat/fontTags'
import { HIDDEN_IMAGE_PATH, idImage, messagePart, notesData, userMessagesData } from '../chat/testing'
import { toolBlockText } from '../chat/toolBlocks'
import { conversationPreview, messageCount } from './summaries'
import type { ContentNodeData, SectionData } from './types'

function textNode(text: string): ContentNodeData {
  return { kind: 'text', text }
}

function section(role: SectionData['role'], nodes: ContentNodeData[]): SectionData {
  return { role, nodes }
}

describe('conversation summaries', () => {
  it('counts visible messages and builds a normalized preview from text and prompt nodes', () => {
    const sections = [
      section('user', [textNode('   ')]),
      section('user', [textNode('Hello\nthere')]),
      section('agent', [{ kind: 'prompt', id: 'p1', promptId: null, name: 'summary', body: 'Prompt body\nwith spacing', expanded: false }]),
    ]

    expect(messageCount(sections)).toBe(2)
    expect(conversationPreview(sections)).toBe('Hello there Prompt body with spacing')
  })

  it('leaves the tool blocks of agent text out of the preview and keeps the same text in user text', () => {
    const block = toolBlockText({ id: 'call_1', name: 'model_list', status: 'success', arguments: {}, result: '12 models' })
    const sections = [
      section('user', [textNode(`Like:\n${block}`)]),
      section('agent', [textNode(`${block}\nThere are 12.`)]),
    ]

    expect(conversationPreview(sections))
      .toBe('Like: <dez:tool id="call_1" name="model_list"> 12 models </dez:tool> There are 12.')
  })

  it('shows the media tags of agent and user text as labels', () => {
    const video = '<dez:video id="b" type="video/mp4" src="/home/u/.config/dez/assets/generated/video/v1.mp4" url="https://cdn.example/v.mp4"/>'
    const audio = '<dez:audio id="c" type="audio/mpeg"/>'
    const pasted = '<dez:video id="d" type="video/mp4" src="/home/u/.config/dez/assets/video/v2.mp4"/>'
    const sections = [
      section('user', [textNode(`Like:\n${audio}\n${pasted}`)]),
      section('agent', [textNode(`Here it is.\n${video}\n${audio}\nDone.`)]),
    ]

    expect(conversationPreview(sections)).toBe('Like: [audio] [video] Here it is. [video] [audio] Done.')
  })

  // A clip tag is a line of Dez: it ends the fence that a reply left open,
  // so the image after it is no code.
  it('shows an image of agent text after a clip tag that ends an open fence as a label', () => {
    const audio = '<dez:audio id="c" type="audio/mpeg"/>'
    const sections = [section('agent', [textNode(`\`\`\`js\nlet a =\n${audio}\n${idImage(HIDDEN_IMAGE_PATH, 'd')}`)])]

    expect(conversationPreview(sections)).toBe('```js let a = [audio] [image]')
  })

  it('shows the app tags of agent and user text as labels with the name of the app, and a tag in code as its text', () => {
    const sections = [
      section('user', [textNode('Why is it empty?\n<dez:app name="notes"/>\n\n`<dez:app name="notes"/>`')]),
      section('agent', [textNode('Here it is.\n\n<dez:app name="unit-converter" open="1"/>\n\nTry it.')]),
    ]

    expect(conversationPreview(sections)).toBe('Why is it empty? [app notes] `<dez:app name="notes"/>` Here it is. [app unit-converter] Try it.')
  })

  it('shows a font tag as a label with the name of its font, and no path', () => {
    const tag = fontTagText({ id: 'f', type: 'font/ttf', src: '/home/u/.config/dez/assets/fonts/k3x9.ttf', name: 'Foco Bold', other: [] })

    expect(conversationPreview([section('user', [textNode(`Use this font:\n${tag}\nfor the title.`)])])).toBe('Use this font: [font Foco Bold] for the title.')
  })

  // In a later agent section and in a user section the tag is plain text,
  // which the editor shows.
  it('shows the notes of a compaction block for people in the preview, and only that block', () => {
    const data = { count: 2, lastId: 'c', pictures: [] }
    const tag = compactionTagText(data)
    const sections = [
      section('agent', [textNode(`${compactionBlockText(data, `Notes of the work.\n${idImage(HIDDEN_IMAGE_PATH, 'b', true)}`)}\nTyped after it.`)]),
      section('user', [textNode('ask')]),
      section('agent', [textNode(`${tag}\nanswer`)]),
    ]

    expect(messageCount(sections)).toBe(3)
    expect(conversationPreview(sections)).toBe(`Notes of the work. [image @b] Typed after it. ask ${tag} answer`)
    expect(conversationPreview([section('user', [textNode(`${tag}\nask`)])])).toBe(`${tag} ask`)
  })

  // The preview keeps 160 characters: the cut falls in `@ab`, after `@a`.
  it('drops an id label of the notes that the cut of the preview splits', () => {
    const notes = `${'x'.repeat(150)}\n${idImage(HIDDEN_IMAGE_PATH, 'ab', true)}`
    const sections = [section('agent', [textNode(compactionBlockText({ count: 1, lastId: 'ab', pictures: [] }, notes))])]

    expect(conversationPreview(sections)).toBe(`${'x'.repeat(150)}…`)
  })

  // Notes of a second compaction: the first, a kept earlier, and the final
  // message of the user, and the messages that both compactions left out.
  it('counts the messages of the user up to the number of the final one of the notes, and starts the preview with the first kept one, with no path and with a short mark', () => {
    const notes = compactionNotesText(notesData({
      requirements: 'Draw the fox.',
      ...userMessagesData([`Make a fox like\n${idImage(HIDDEN_IMAGE_PATH, 'a', true)}\n${markText({ source: 4, compaction: 1 })}`, 'Keep the fur.', 'Go on.'], [2, 3]),
    }))
    const sections = [
      section('agent', [textNode(`${compactionBlockText({ count: 2, lastId: 'a', pictures: [] }, notes)}\nDone.`)]),
      section('user', [textNode('Thanks')]),
    ]
    const preview = conversationPreview(sections)

    expect(messageCount(sections)).toBe(7)
    expect(preview).toMatch(/^Make a fox like \[image\] \[…\] ## Requirements and decisions Draw the fox\. /)
    expect(preview).not.toContain(HIDDEN_IMAGE_PATH)
  })

  // Notes of the Dez before the numbers: the first message, one kept
  // middle message, the line of the count of the left-out ones, and the
  // final message.
  it('counts the messages of the notes of an older Dez by their parts and the count of the left-out ones', () => {
    const notes = [
      'Draw the fox.',
      '## User messages',
      '### First message',
      messagePart('Make a fox.'),
      '### Relevant middle messages',
      'Dez left out 3 other messages of the user here: the work at hand no longer needed their words.',
      messagePart('Keep the fur.'),
      '### Final message',
      messagePart('Go on.'),
    ].join('\n\n')
    const sections = [section('agent', [textNode(`${compactionBlockText({ count: 1, lastId: null, pictures: [] }, notes)}\nDone.`)])]

    expect(messageCount(sections)).toBe(7)
    expect(conversationPreview(sections)).toMatch(/^Make a fox\. /)
  })
})
