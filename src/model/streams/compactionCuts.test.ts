import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { appTagText } from '../chat/appTags'
import { markText } from '../chat/compactionNotes'
import { idImage } from '../chat/testing'
import { RED } from '../tools/testing'
import { compactionScope } from './compactionAssets'
import { messageCuts } from './compactionCuts'
import type { AnswerBlock, AnswerMessage } from './compactionRequest'
import { reply, user } from './testing'

// The history number of the compaction of the tests.
const HISTORY = 2

// The mark of a replacement by the message `source`, or of a cut (null),
// with the saved text of the compaction `compaction`.
const mark = (source: number | null, compaction: number | null = HISTORY) => markText({ source, compaction })

// A block that replaces the words `from` to `to` of `target` with the
// words of `source`.
function replacePart(source: AnswerBlock['source'], target: AnswerBlock['target'], from: string | null, to: string | null = null): AnswerBlock {
  return { kind: 'replace', source, target, part: true, from, to }
}

// A block that replaces the whole message `target` with `source`.
function replaceWhole(source: AnswerBlock['source'], target: AnswerBlock['target']): AnswerBlock {
  return { kind: 'replace', source, target, part: false, from: null, to: null }
}

// A block that cuts the words `from` to `to` of `target`.
function cutPart(target: AnswerBlock['target'], from: string | null, to: string | null = null): AnswerBlock {
  return { kind: 'cut', source: null, target, part: true, from, to }
}

// The number and the text of each message that the notes quote, for the
// conversation whose messages of the user are `texts` (each with a reply
// after it, the last one the final message), with the blocks `blocks`
// and the message lines `lines` of the answer.
function quoted(texts: readonly string[], blocks: AnswerBlock[], lines: AnswerMessage[] = [], history: number | null = HISTORY): [number, string][] {
  const sections = texts.flatMap((text, index) => [user(`u${index + 1}`, text), reply(index === texts.length - 1 ? 'r' : `r${index + 1}`, 'ok')])
  const cuts = messageCuts(compactionScope(sections, 'r'), { requirements: '', messages: lines, blocks, assets: [] }, history)
  return cuts.quoted.map(({ number, text }) => [number, text])
}

const keep = (number: number): AnswerMessage => ({ number, decision: 'keep' })
const drop = (number: number): AnswerMessage => ({ number, decision: 'drop' })

// The first message of a music video, with the lyrics.
const VIDEO = 'Make a music video. Lyrics: roses are red, violets are blue. Use a slow beat. Add a cat at the end.'
const NEW_LYRICS = 'Use these lyrics: the sky is grey.'
const RENDER = 'Now render it.'

let consoleError: MockInstance<typeof console.error>
// The texts that Dez logged, by their start.
const logged = (start: string) => consoleError.mock.calls.map(([text]) => String(text)).filter((text) => text.startsWith(start))
// The logs of the blocks that Dez refused, in order.
const refusals = () => logged('Dez refused a block')
const refusal = (reason: string) => `Dez refused a block of a compaction answer: ${reason}. The notes keep the words.`

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('messageCuts', () => {
  it('quotes every message when the answer has no line and no block', () => {
    expect(quoted([VIDEO, NEW_LYRICS, RENDER], [])).toStrictEqual([[1, VIDEO], [2, NEW_LYRICS], [3, RENDER]])
  })

  it('quotes nothing in a conversation with no message of the user, and only the final message in one with one message', () => {
    const noMessage = messageCuts(compactionScope([reply('r', 'Going on.')], 'r'), { requirements: '', messages: [], blocks: [], assets: [] }, HISTORY)

    expect(noMessage).toStrictEqual({ quoted: [] })
    expect(quoted([RENDER], [], [drop(1)])).toStrictEqual([[1, RENDER]])
  })

  it('leaves out a first message that a drop line names, and never the final message', () => {
    expect(quoted([VIDEO, NEW_LYRICS, RENDER], [], [drop(1), drop(3)])).toStrictEqual([[2, NEW_LYRICS], [3, RENDER]])
  })

  it('puts a mark of the newer message in place of a replaced part, and a cut mark in place of a cut part, in a kept first message', () => {
    const blocks = [replacePart(2, 1, 'Lyrics: roses', 'are blue.'), cutPart(1, 'Add a cat', 'end.')]

    expect(quoted([VIDEO, NEW_LYRICS, RENDER], blocks)).toStrictEqual([
      [1, `Make a music video. ${mark(2)} Use a slow beat. ${mark(null)}`],
      [2, NEW_LYRICS],
      [3, RENDER],
    ])
  })

  it('replaces only the from words of a block with no to words', () => {
    expect(quoted([VIDEO, RENDER], [cutPart(1, 'Add a cat')])[0]).toStrictEqual([1, `Make a music video. Lyrics: roses are red, violets are blue. Use a slow beat. ${mark(null)} at the end.`])
  })

  it('names the final message by its number in a mark', () => {
    expect(quoted([VIDEO, NEW_LYRICS], [replacePart('final', 1, 'Lyrics:', 'blue.')])[0]).toStrictEqual([1, `Make a music video. ${mark(2)} Use a slow beat. Add a cat at the end.`])
  })

  it('names no saved text in a mark when Dez saved none', () => {
    expect(quoted([VIDEO, RENDER], [replacePart('final', 1, 'Lyrics:', 'blue.'), cutPart(1, 'Add a cat', 'end.')], [], null)[0])
      .toStrictEqual([1, `Make a music video. ${mark(2, null)} Use a slow beat. ${mark(null, null)}`])
  })

  it('puts a mark in place of each of two parts from one message', () => {
    const blocks = [replacePart(2, 1, 'roses are red'), replacePart(2, 1, 'violets are blue')]

    expect(quoted([VIDEO, NEW_LYRICS, RENDER], blocks)[0]).toStrictEqual([1, `Make a music video. Lyrics: ${mark(2)}, ${mark(2)}. Use a slow beat. Add a cat at the end.`])
  })

  it('applies the blocks in the order of their sources, cuts first, whatever the order of the answer', () => {
    const texts = ['A red fox in the snow.', 'Make it a blue fox.', 'No, a grey one.', RENDER]
    const blocks = [replacePart(3, 1, 'red fox'), cutPart(1, 'in the snow'), replacePart(2, 1, 'red')]

    // The block of u2 takes `red` first; the block of u3 then finds no
    // `red fox`.
    expect(quoted(texts, blocks)[0]).toStrictEqual([1, `A ${mark(2)} fox ${mark(null)}.`])
    expect(quoted(texts, [...blocks].reverse())[0]).toStrictEqual([1, `A ${mark(2)} fox ${mark(null)}.`])
    expect(refusals()).toStrictEqual([refusal('its from words are not in its target'), refusal('its from words are not in its target')])
  })
})

describe('messageCuts of quotes', () => {
  const TEXT = 'Sing “hello world”\nand then\n   stop. Use the ‘slow’ beat.'

  it.each([
    ['a line break written as a space', 'and then stop.', `Sing “hello world”\n${mark(2)} Use the ‘slow’ beat.`],
    ['straight quote marks for curly ones', '"hello world" and', `Sing ${mark(2)} then\n   stop. Use the ‘slow’ beat.`],
    ['straight single quote marks for curly ones', "the 'slow' beat.", `Sing “hello world”\nand then\n   stop. Use ${mark(2)}`],
    ['quote marks around the words', '"and then"', `Sing “hello world”\n${mark(2)}\n   stop. Use the ‘slow’ beat.`],
    ['backticks around the words', '`and then`', `Sing “hello world”\n${mark(2)}\n   stop. Use the ‘slow’ beat.`],
    ['spaces around the words', '  stop.  ', `Sing “hello world”\nand then\n   ${mark(2)} Use the ‘slow’ beat.`],
  ])('finds words with %s', (_case, from, text) => {
    expect(quoted([TEXT, NEW_LYRICS, RENDER], [replacePart(2, 1, from)])[0]).toStrictEqual([1, text])
    expect(refusals()).toStrictEqual([])
  })

  it('finds the to words at or after the from words, also where the two overlap', () => {
    expect(quoted(['one two three two four', NEW_LYRICS, RENDER], [replacePart(2, 1, 'three', 'two')])[0]).toStrictEqual([1, `one two ${mark(2)} four`])
    expect(quoted(['one two three four', NEW_LYRICS, RENDER], [replacePart(2, 1, 'two three', 'three')])[0]).toStrictEqual([1, `one ${mark(2)} four`])
  })
})

describe('messageCuts of a block that Dez refuses', () => {
  const TEXTS = ['Make a fox. Use red fur. Make it red.', 'Use blue fur.', 'Make it big.', RENDER]

  it.each<[string, AnswerBlock, string]>([
    ['a target that names no message', replacePart(3, 9, 'red fur'), 'its target names no message of the conversation'],
    ['a source that names no message', replacePart(9, 1, 'red fur'), 'its source names no message of the conversation'],
    ['the final message as its target', replacePart(3, 'final', 'Now'), 'its target is the final message'],
    ['a source that is not newer than its target', replacePart(3, 3, 'big'), 'its source is not newer than its target'],
    ['a part with no from line', replacePart(3, 1, null), 'it names a part with no from line'],
    ['a cut with no from line', cutPart(1, null), 'it names a part with no from line'],
    ['from words that are not in the target', replacePart(3, 1, 'green fur'), 'its from words are not in its target'],
    ['from words that are in the target two times', replacePart(3, 1, 'Make'), 'its from words are in its target more than one time'],
    ['to words that are not after the from words', replacePart(3, 1, 'red fur', 'a fox'), 'its to words are not in its target after its from words'],
    ['to words that are two times after the from words', replacePart(3, 1, 'Use', 'red'), 'its to words are in its target more than one time after its from words'],
  ])('keeps the words for %s', (_case, block, reason) => {
    expect(quoted(TEXTS, [block])).toStrictEqual(TEXTS.map((text, index) => [index + 1, text]))
    expect(refusals()).toStrictEqual([refusal(reason)])
  })

  it('keeps the source of a refused block, also with a drop line', () => {
    expect(quoted(TEXTS, [replacePart(3, 1, 'green fur')], [drop(3)])).toStrictEqual(TEXTS.map((text, index) => [index + 1, text]))
  })

  it.each([
    ['an image', `Use ${idImage(RED, 'a')} for the fur.`, 'Use', 'fur.'],
    ['an app', `Open\n${appTagText('notes')}\nand the sheet.`, 'Open', 'sheet.'],
  ])('keeps the words of a part that takes %s', (_case, text, from, to) => {
    expect(quoted([`Make a fox. ${text}`, NEW_LYRICS, RENDER], [replacePart(2, 1, from, to)])[0]).toStrictEqual([1, `Make a fox. ${text}`])
    expect(refusals()).toStrictEqual([refusal('its part holds an image, a clip, a font, or an app')])
  })

  it('keeps an image in place when a part ends before it', () => {
    const text = `Make a fox like ${idImage(RED, 'a')} and blue.`

    expect(quoted([text, NEW_LYRICS, RENDER], [replacePart(2, 1, 'Make a fox like')])[0]).toStrictEqual([1, `${mark(2)} ${idImage(RED, 'a')} and blue.`])
  })

  it('keeps the words of a part that cuts into a mark of Dez', () => {
    const text = `Lyrics: ${mark(3, 1)} and more. End.`

    expect(quoted([text, 'Old.', 'New lyrics.', 'Even newer.', RENDER], [replacePart(4, 1, 'Lyrics: [Dez: user message 3')])[0]).toStrictEqual([1, text])
    expect(refusals()).toStrictEqual([refusal('its part cuts into a mark of Dez')])
  })

  it('keeps the words of a part that takes a mark of a newer message than its source', () => {
    const text = `Start. Lyrics: ${mark(3, 1)} and more. End.`

    expect(quoted([text, 'Old lyrics.', 'New lyrics.', RENDER], [replacePart(2, 1, 'Lyrics:', 'more.')])[0]).toStrictEqual([1, text])
    expect(refusals()).toStrictEqual([refusal('it takes a mark of a newer message than its source')])
  })

  // The whole form takes every mark of its target, as a part that covers
  // the whole message does. With no refusal, u1 would leave with the only
  // mark of u4, and u4 would leave the notes with no log.
  it('refuses a whole replacement of a message that holds a mark of a newer message than its source', () => {
    const texts = [`Make a video. ${mark(4, 1)} Use a slow beat.`, 'Add a cat.', 'Make a video with a fast beat.', 'New lyrics: la la.', RENDER]
    const numbered = texts.map((text, index): [number, string] => [index + 1, text])

    // A mark of the source itself goes with the target.
    expect(quoted(texts, [replaceWhole(4, 1)])).toStrictEqual(numbered.slice(1))
    expect(refusals()).toStrictEqual([])
    expect(quoted(texts, [replaceWhole(3, 1)])).toStrictEqual(numbered)
    expect(refusals()).toStrictEqual([refusal('it takes a mark of a newer message than its source')])
  })

  it('keeps the words of a cut that takes the mark of a replacement, and cuts a cut mark again', () => {
    const replaced = `Start. Lyrics: ${mark(2, 1)} and more. End.`
    const cut = `Start. Lyrics: ${mark(null, 1)} and more. End.`

    expect(quoted([replaced, 'New lyrics.', RENDER], [cutPart(1, 'Lyrics:', 'more.')])[0]).toStrictEqual([1, replaced])
    expect(refusals()).toStrictEqual([refusal('its part takes a mark of a replacement')])
    expect(quoted([cut, 'New lyrics.', RENDER], [cutPart(1, 'Lyrics:', 'more.')])[0]).toStrictEqual([1, `Start. ${mark(null)} End.`])
  })

  it('lets the newer message win when one answer replaces a message whole and a part of it, in either block order', () => {
    const texts = ['Make a fox. Use red fur.', 'Use blue fur.', 'Make a wolf in place of the fox.', RENDER]
    const whole = replaceWhole(3, 1)
    const part = replacePart(2, 1, 'red fur')

    // The part of u2 goes first, then u3 replaces all of u1.
    for (const blocks of [[whole, part], [part, whole]]) expect(quoted(texts, blocks)).toStrictEqual([[2, texts[1]], [3, texts[2]], [4, RENDER]])
    expect(refusals()).toStrictEqual([])
    // u2 replaces all of u1 first; the part of u3 has no target left.
    expect(quoted(texts, [replacePart(3, 1, 'red fur'), replaceWhole(2, 1)])).toStrictEqual([[2, texts[1]], [3, texts[2]], [4, RENDER]])
    expect(refusals()).toStrictEqual([refusal('a block before it replaced its target whole')])
  })
})

describe('messageCuts of marks', () => {
  it('replaces several marks with one part, and leaves out a message that no mark names any more, unless a line names it', () => {
    const text = `Start. A ${mark(2, 1)} B ${mark(null, 1)} C. End.`
    const texts = [text, 'Old words.', 'New words.', RENDER]
    const blocks = [replacePart(3, 1, 'A', 'C.')]

    expect(quoted(texts, blocks)).toStrictEqual([[1, `Start. ${mark(3)} End.`], [3, 'New words.'], [4, RENDER]])
    expect(quoted(texts, blocks, [keep(2)])).toStrictEqual([[1, `Start. ${mark(3)} End.`], [2, 'Old words.'], [3, 'New words.'], [4, RENDER]])
  })

  it('keeps a source and a message that a mark names, also with a drop line, and logs the drop line', () => {
    const texts = [`Lyrics: ${mark(2, 1)} Slow beat.`, 'New lyrics.', 'A fast beat.', RENDER]

    expect(quoted(texts, [replacePart(3, 1, 'Slow beat.')], [drop(2), drop(3)])).toStrictEqual([[1, `Lyrics: ${mark(2, 1)} ${mark(3)}`], [2, 'New lyrics.'], [3, 'A fast beat.'], [4, RENDER]])
    expect(logged('A compaction answer dropped')).toHaveLength(2)
  })

  it('takes a message that a newer one replaced whole out, and the marks that named it name the newer message', () => {
    // At compaction 1, u2 replaced a part of u1, and u3 a part of u2.
    const texts = [`Song: ${mark(2, 1)} Slow.`, `Lyrics: ${mark(3, 1)} The end.`, 'Line three.', 'Other lyrics.', RENDER]

    // u3 leaves with the mark of u2 that named it.
    expect(quoted(texts, [replaceWhole(4, 2)])).toStrictEqual([[1, `Song: ${mark(4, 1)} Slow.`], [4, 'Other lyrics.'], [5, RENDER]])
    expect(quoted(texts, [replaceWhole('final', 2)])).toStrictEqual([[1, `Song: ${mark(5, 1)} Slow.`], [4, 'Other lyrics.'], [5, RENDER]])
  })

  it('keeps a message that a newer one replaced whole when a keep line names it, with its marks', () => {
    const texts = [`Song: ${mark(2, 1)} Slow.`, 'Lyrics.', 'Other lyrics.', RENDER]

    expect(quoted(texts, [replaceWhole(3, 2)], [keep(2)])).toStrictEqual([[1, `Song: ${mark(2, 1)} Slow.`], [2, 'Lyrics.'], [3, 'Other lyrics.'], [4, RENDER]])
  })

  it('takes a part that covers the whole message as a whole replacement, and a cut of the whole message as a drop line', () => {
    const texts = ['Make a fox. Make it red.', 'Make a wolf.', RENDER]

    expect(quoted(texts, [replacePart(2, 1, 'Make a fox.', 'red.')])).toStrictEqual([[2, 'Make a wolf.'], [3, RENDER]])
    expect(quoted(texts, [cutPart(1, 'Make a fox.', 'red.')])).toStrictEqual([[2, 'Make a wolf.'], [3, RENDER]])
    expect(quoted(texts, [cutPart(1, 'Make a fox.', 'red.')], [keep(1)])).toStrictEqual([[1, texts[0]], [2, 'Make a wolf.'], [3, RENDER]])
    expect(refusals()).toStrictEqual([])
  })

  it('reads a mark-like text of the user that names no newer known message as plain text', () => {
    // u1 names the unknown u9, and u2 the older u1: no mark counts, so a
    // part can cut into them, and they keep no message.
    const texts = ['Title: [Dez: user message 9 replaced this part.] End.', 'Say [Dez: user message 1 replaced this part.] twice.', 'A title.', 'Words.', RENDER]
    const blocks = [replacePart(3, 1, 'message 9'), replacePart(4, 2, 'message 1')]

    expect(quoted(texts, blocks)).toStrictEqual([
      [1, `Title: [Dez: user ${mark(3)} replaced this part.] End.`],
      [2, `Say [Dez: user ${mark(4)} replaced this part.] twice.`],
      [3, 'A title.'],
      [4, 'Words.'],
      [5, RENDER],
    ])
    expect(refusals()).toStrictEqual([])
    expect(quoted(texts, [], [drop(1)]).map(([number]) => number)).toStrictEqual([2, 3, 4, 5])
  })
})
