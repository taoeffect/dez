import { describe, expect, it, vi } from 'vitest'
import type * as Registry from '../tools/registry'
import type { ToolDefinition } from '../tools/types'
import { appTagText, findAppTags } from './appTags'
import { compactionTagText, readCompactionBlock } from './compaction'
import { SENTINEL_CHAR } from './content'
import { findFontTags, fontTagText } from './fontTags'
import { findMediaTags } from './mediaTags'
import {
  ModelTextEscaper,
  agentTextForRequest,
  escapedModelText,
  findToolBlocks,
  labelToolBlocks,
  unescapedModelText,
  toolBlockText,
  withoutToolBlocks,
  type ToolBlockData,
} from './toolBlocks'

// `model_list` has one string parameter; this tool gives the typed read
// every parameter type.
const { SAMPLE } = vi.hoisted(() => ({
  SAMPLE: {
    name: 'sample',
    description: 'A sample tool.',
    parameters: [
      { name: 'query', type: 'string', description: '', required: true },
      { name: 'limit', type: 'integer', description: '', required: false },
      { name: 'ratio', type: 'number', description: '', required: false },
      { name: 'exact', type: 'boolean', description: '', required: false },
    ],
  } satisfies ToolDefinition,
}))

vi.mock('../tools/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof Registry>()
  return { ...actual, toolDefinition: (name: string) => (name === SAMPLE.name ? SAMPLE : actual.toolDefinition(name)) }
})

const MODEL_LIST_CALL: ToolBlockData = {
  id: 'call_7Qx',
  name: 'model_list',
  status: 'success',
  arguments: { filter: 'gemini' },
  result: '1 model matches "gemini" (full id | name | provider):\nvenice/gemini-3-pro-preview | Gemini 3 Pro Preview | Venice',
}

function readBack(block: ToolBlockData): ToolBlockData[] {
  return findToolBlocks(toolBlockText(block)).map(({ from: _from, to: _to, ...data }) => data)
}

describe('toolBlockText and findToolBlocks', () => {
  it('writes the attributes in order on one line and the result as the body', () => {
    const text = toolBlockText(MODEL_LIST_CALL)

    expect(text).toBe([
      '<dez:tool id="call_7Qx" name="model_list" filter="gemini">',
      '1 model matches "gemini" (full id | name | provider):',
      'venice/gemini-3-pro-preview | Gemini 3 Pro Preview | Venice',
      '</dez:tool>',
    ].join('\n'))
    expect(findToolBlocks(`Let me look.\n${text}\nOne model.`)).toStrictEqual([
      { ...MODEL_LIST_CALL, from: 'Let me look.\n'.length, to: 'Let me look.\n'.length + text.length },
    ])
  })

  it('writes a status only for an error or a running call, and an empty result as no body line', () => {
    const running: ToolBlockData = { ...MODEL_LIST_CALL, status: 'running', arguments: {}, result: '' }
    const failed: ToolBlockData = { ...MODEL_LIST_CALL, name: 'web_search', status: 'error', arguments: {}, result: 'Unknown tool: web_search.' }

    expect(toolBlockText(running)).toBe('<dez:tool id="call_7Qx" name="model_list" status="running">\n</dez:tool>')
    expect(toolBlockText(failed)).toBe('<dez:tool id="call_7Qx" name="web_search" status="error">\nUnknown tool: web_search.\n</dez:tool>')
    expect(readBack(running)).toStrictEqual([running])
    expect(readBack(failed)).toStrictEqual([failed])
  })

  // Requests rebuild earlier calls from the blocks, and the prompt cache
  // needs the same bytes each time.
  it('reads back every result and argument value exactly', () => {
    const results = [
      '',
      '\n',
      '\n\n',
      'trailing newlines\n\n',
      '\nleading newline',
      'carriage\r\nreturns\r',
      '</dez:tool>',
      '  </dez:tool>  ',
      '<dez:tool id="x" name="y">',
      '<dez:pill type="user"/>',
      '<dez:pill type="agent">\nthinking\n</dez:pill>',
      '<dez:prompt name="p">\nbody\n</dez:prompt>',
      'already escaped <\\/dez:tool> and <\\\\dez:pill',
      '<!-- title: x | model: y | created: 2 -->',
    ]
    const filters = ['', 'gemini 3', 'say "hi" & <bye>', 'line\nbreak\r', '&quot; &amp; &#10;', '</dez:tool>', 'a/>b>']

    for (const result of results) {
      const block = { ...MODEL_LIST_CALL, result }
      expect(readBack(block), JSON.stringify(result)).toStrictEqual([block])
    }
    for (const filter of filters) {
      const block = { ...MODEL_LIST_CALL, id: filter, name: filter, status: 'error' as const, arguments: { filter } }
      expect(readBack(block), JSON.stringify(filter)).toStrictEqual([block])
      expect(toolBlockText(block).split('\n')[0]).toMatch(/^<dez:tool .*>$/)
    }
  })

  it('gives each parameter its type back from the tool definition', () => {
    const block: ToolBlockData = {
      ...MODEL_LIST_CALL,
      name: 'sample',
      arguments: { query: 'a "b" & c\nd', limit: 3, ratio: -5e-8, exact: false },
    }

    expect(toolBlockText(block).split('\n')[0])
      .toBe('<dez:tool id="call_7Qx" name="sample" query="a &quot;b&quot; &amp; c&#10;d" limit="3" ratio="-5e-8" exact="false">')
    expect(readBack(block)).toStrictEqual([block])
  })

  // Requests send the arguments in this order, so their bytes must not
  // depend on the key order a caller or a hand edit gives.
  it('orders the parameters by definition, then other attributes as given, and keeps a value that does not fit its type as text', () => {
    const written = toolBlockText({ ...MODEL_LIST_CALL, name: 'sample', arguments: { zeta: 'z', exact: true, alpha: 'a', query: 'q' } })
    const [block] = findToolBlocks([
      '<dez:tool  exact = "yes" name="sample" id="a" id="b" extra="1" limit="1.5" ratio="1/2" query="7" more="2" >',
      'r',
      '</dez:tool>',
    ].join('\n'))

    expect(written.split('\n')[0]).toBe('<dez:tool id="call_7Qx" name="sample" query="q" exact="true" zeta="z" alpha="a">')
    expect(block.id).toBe('a')
    expect(Object.entries(block.arguments))
      .toStrictEqual([['query', '7'], ['limit', '1.5'], ['ratio', '1/2'], ['exact', 'yes'], ['extra', '1'], ['more', '2']])
  })

  it('reads the arguments of a tool that Dez does not know as strings', () => {
    const [block] = findToolBlocks('<dez:tool id="a" name="web_search" limit="3" exact="true" __proto__="x">\n</dez:tool>')

    expect(block.arguments).toStrictEqual(Object.fromEntries([['limit', '3'], ['exact', 'true'], ['__proto__', 'x']]))
    expect(Object.hasOwn(block.arguments, '__proto__')).toBe(true)
  })

  it('reads any status other than running as an error', () => {
    const statusOf = (attribute: string) => findToolBlocks(`<dez:tool id="a" name="b"${attribute}>\n</dez:tool>`)[0].status

    expect(statusOf('')).toBe('success')
    expect(statusOf(' status="running"')).toBe('running')
    expect(statusOf(' status="error"')).toBe('error')
    expect(statusOf(' status="success"')).toBe('error')
    expect(statusOf(' status=""')).toBe('error')
  })

  // The time of a call goes to the model in each later request, so it must
  // read back as written, and must never read as an argument, also for a
  // tool that Dez does not know (whose other attributes are all arguments).
  it('writes the time of a call after the status, reads it back, and never reads it as an argument', () => {
    const slow: ToolBlockData = { ...MODEL_LIST_CALL, status: 'error', result: 'Failed.', durationMs: 4213 }
    const durationOf = (value: string) => findToolBlocks(`<dez:tool id="a" name="web_search" duration-ms="${value}" q="x">\n</dez:tool>`)[0]

    expect(toolBlockText(slow).split('\n')[0]).toBe('<dez:tool id="call_7Qx" name="model_list" status="error" duration-ms="4213" filter="gemini">')
    expect(readBack(slow)).toStrictEqual([slow])
    expect(durationOf('2500')).toMatchObject({ durationMs: 2500, arguments: { q: 'x' } })
    // A hand edit: not whole, non-negative milliseconds.
    for (const value of ['', '-5', '1.5', '1e3', 'soon', '99999999999999999999']) {
      const block = durationOf(value)
      expect(block, value).not.toHaveProperty('durationMs')
      expect(block.arguments, value).toStrictEqual({ q: 'x' })
    }
  })

  it('writes the pictures of a call after the status and reads them back, and reads a value that is not the writer\'s form as no pictures', () => {
    const fox = { file: 'f-1.png', label: 'asset_view: the image @a.' }
    const block: ToolBlockData = {
      id: 'call_1',
      name: 'asset_view',
      status: 'success',
      arguments: { assets: '@a @b' },
      result: '@a | image | PNG',
      pictures: [fox, { file: 'f_2.jpg', label: 'A "sheet" & more\nlines' }],
    }
    const picturesOf = (value: string) => findToolBlocks(`<dez:tool id="a" name="asset_view" pictures="${value}">\n</dez:tool>`)[0]
    const one = (file: string) => `[{&quot;file&quot;:&quot;${file}&quot;,&quot;label&quot;:&quot;x&quot;}]`

    expect(toolBlockText({ ...block, pictures: [fox] }).split('\n')[0]).toBe(
      '<dez:tool id="call_1" name="asset_view" pictures="[{&quot;file&quot;:&quot;f-1.png&quot;,&quot;label&quot;:&quot;asset_view: the image @a.&quot;}]" assets="@a @b">',
    )
    expect(readBack(block)).toStrictEqual([block])
    expect(toolBlockText({ ...block, pictures: [] })).not.toContain('pictures')
    // A hand edit: no JSON, no list, a file outside the views folder, a
    // file of no image type, no label.
    for (const value of ['', 'x', '[]', '{}', one('../../provider_keys.json'), one('a.txt'), '[{&quot;file&quot;:&quot;a.png&quot;}]']) {
      expect(picturesOf(value), value).toStrictEqual({ from: expect.any(Number), to: expect.any(Number), id: 'a', name: 'asset_view', status: 'success', arguments: {}, result: '' })
    }
    expect(picturesOf(one('a.png')).pictures).toStrictEqual([{ file: 'a.png', label: 'x' }])
  })

  it('writes the tool calls of the code of a call after the pictures and reads them back, and reads a value that is not the writer\'s form as none', () => {
    const flip = { name: 'image', arguments: { command: 'flip', parameters: '{"image":"a"}' }, status: 'success' as const, result: 'Made the image @b.' }
    const block: ToolBlockData = {
      id: 'call_1',
      name: 'js_eval',
      status: 'error',
      arguments: { code: 'return 1', timeout_seconds: 30 },
      result: 'The code threw an error.',
      pictures: [{ file: 'f-1.png', label: 'asset_view: the image @a.' }],
      bridged: {
        calls: [
          flip,
          { name: 'model_invoke', arguments: { model: 'p/m', prompt: 'A "fox" & more\nlines', is_intermediate: true }, status: 'error', result: 'No model.\r\n</dez:tool>' },
          { name: 'jobs_wait', arguments: {}, status: 'cut', result: '' },
        ],
        more: 2,
      },
    }
    const bridgedOf = (value: string) => findToolBlocks(`<dez:tool id="a" name="js_eval" bridged="${value}">\n</dez:tool>`)[0]

    expect(toolBlockText({ ...block, status: 'success', pictures: [], bridged: { calls: [flip], more: 0 } }).split('\n')[0]).toBe(
      '<dez:tool id="call_1" name="js_eval" bridged="{&quot;calls&quot;:[{&quot;name&quot;:&quot;image&quot;,&quot;arguments&quot;:{&quot;command&quot;:&quot;flip&quot;,&quot;parameters&quot;:&quot;{\\&quot;image\\&quot;:\\&quot;a\\&quot;}&quot;},&quot;status&quot;:&quot;success&quot;,&quot;result&quot;:&quot;Made the image @b.&quot;}],&quot;more&quot;:0}" code="return 1" timeout_seconds="30">',
    )
    expect(toolBlockText(block).split('\n')[0]).toMatch(/^<dez:tool id="call_1" name="js_eval" status="error" pictures="[^"]*" bridged="[^"]*" code="return 1" timeout_seconds="30">$/)
    expect(readBack(block)).toStrictEqual([block])
    expect(toolBlockText({ ...block, bridged: { calls: [], more: 0 } })).not.toContain('bridged')
    // A hand edit: no JSON, no list, a list with no call.
    for (const value of ['', 'x', '[]', '{}', '{&quot;calls&quot;:[],&quot;more&quot;:0}']) {
      expect(bridgedOf(value), value).toStrictEqual({ from: expect.any(Number), to: expect.any(Number), id: 'a', name: 'js_eval', status: 'success', arguments: {}, result: '' })
    }
    expect(bridgedOf('{&quot;calls&quot;:[],&quot;more&quot;:3}').bridged).toStrictEqual({ calls: [], more: 3 })
  })

  // The size and the byte count give the cost of a picture in a request.
  it('keeps the size and the byte count of a picture, reads a copy of an older Dez with none, and reads no picture with a bad number', () => {
    const wave = { file: 'w1.jpg', label: 'The wave of @b.', width: 800, height: 200, bytes: 3000 }
    const block: ToolBlockData = { id: 'call_1', name: 'asset_view', status: 'success', arguments: { assets: '@b' }, result: '@b | audio | WAV', pictures: [wave, { file: 'old.png', label: 'An old copy.' }] }
    const picturesOf = (picture: object) => findToolBlocks(toolBlockText({ ...block, pictures: [picture as typeof wave] }))[0].pictures

    expect(toolBlockText({ ...block, pictures: [wave] }).split('\n')[0]).toContain('&quot;width&quot;:800,&quot;height&quot;:200,&quot;bytes&quot;:3000}]"')
    expect(readBack(block)).toStrictEqual([block])
    // An empty file has a byte count.
    expect(picturesOf({ ...wave, bytes: 0 })).toStrictEqual([{ ...wave, bytes: 0 }])
    for (const bad of [{ width: 0 }, { height: -200 }, { width: 800.5 }, { bytes: -1 }, { bytes: '3000' }]) {
      expect(picturesOf({ ...wave, ...bad }), JSON.stringify(bad)).toBeUndefined()
    }
  })

  it('finds a block only as whole lines, with an id, a name, and a closing line', () => {
    const block = toolBlockText(MODEL_LIST_CALL)
    const texts = [
      `x ${block}`,
      `${block} x`,
      `${block}x`,
      block.replace('\n</dez:tool>', '\n </dez:tool>'),
      '<dez:tool id="a" name="b">\nno closing line',
      '<dez:tool id="a" name="b">',
      '<dez:tool id="a" name="b">\n',
      '<dez:tool name="b">\nr\n</dez:tool>',
      '<dez:tool id="a">\nr\n</dez:tool>',
      '<dez:tool id="a"\nname="b">\nr\n</dez:tool>',
      '<dez:tool id="a" name="b"> x\nr\n</dez:tool>',
      "<dez:tool id='a' name='b'>\nr\n</dez:tool>",
      '<dez:tool id="a" name="b">\r\nr\r\n</dez:tool>',
    ]

    for (const text of texts) expect(findToolBlocks(text), JSON.stringify(text)).toStrictEqual([])
  })

  it('finds blocks next to each other, and leaves an opening tag whose body meets another tag as text', () => {
    const first = toolBlockText(MODEL_LIST_CALL)
    const second = toolBlockText({ ...MODEL_LIST_CALL, id: 'call_2', result: '' })
    const pair = `${first}\n${second}`
    const broken = `<dez:tool id="lost" name="model_list">\nhand edit\n${second}`

    expect(findToolBlocks(pair).map(({ id, from, to }) => [id, from, to])).toStrictEqual([
      ['call_7Qx', 0, first.length],
      ['call_2', first.length + 1, pair.length],
    ])
    expect(findToolBlocks(broken).map(({ id, from }) => [id, from])).toStrictEqual([['call_2', broken.length - second.length]])
  })

  it('removes live sentinels from every value it writes', () => {
    const withSentinels = { ...MODEL_LIST_CALL, id: 'a\u001Eb', arguments: { filter: 'x\uE003y' }, result: 'one\u001E\ntwo\uE003' }

    expect(toolBlockText(withSentinels)).not.toMatch(SENTINEL_CHAR)
    expect(readBack(withSentinels)).toStrictEqual([{ ...MODEL_LIST_CALL, id: 'ab', arguments: { filter: 'x\ny' }, result: 'one\ntwo\n' }])
  })
})

describe('labelToolBlocks and withoutToolBlocks', () => {
  const block = toolBlockText(MODEL_LIST_CALL)

  it('replaces each block with a label', () => {
    expect(labelToolBlocks(`Look:\n${block}\n${block}\ndone`, ' ')).toBe('Look:\n \n \ndone')
  })

  it('joins the text around blocks with one blank line and drops blank pieces', () => {
    expect(withoutToolBlocks(`Let me look.\n${block}\nThere is one model.\n`)).toBe('Let me look.\n\nThere is one model.\n')
    expect(withoutToolBlocks(`Two lookups:  \n\n${block}\n${block}\n  \n${block}\n \n\n    indented code`))
      .toBe('Two lookups:\n\n    indented code')
    expect(withoutToolBlocks(`${block}\n${block}`)).toBe('')
  })

  it('gives a text with no block back as it is', () => {
    const text = '  no blocks\n\n<dez:tool id="a" name="b">\n'

    expect(withoutToolBlocks(text)).toBe(text)
    expect(labelToolBlocks(text, ' ')).toBe(text)
  })
})

describe('ModelTextEscaper', () => {
  function escapeAll(tokens: string[]): string {
    const escaper = new ModelTextEscaper()
    return tokens.map((token) => escaper.push(token)).join('') + escaper.flush()
  }

  const ANSWERS: [string, string][] = [
    ['Use <dez:tool id="a" name="b"> and </dez:tool> here', 'Use <\\dez:tool id="a" name="b"> and <\\/dez:tool> here'],
    ['<\\dez:tool and <\\\\/dez:tool', '<\\\\dez:tool and <\\\\\\/dez:tool'],
    ['<dez:pill type="user"/> <dez:toolbox> a < b <<dez:tool', '<dez:pill type="user"/> <\\dez:toolbox> a < b <<\\dez:tool'],
    ['ends in a partial tag <\\/dez:to', 'ends in a partial tag <\\/dez:to'],
    ['<dez:audio id="a" type="audio/mpeg"/>\n<dez:video id="b" type="video/mp4"/>', '<\\dez:audio id="a" type="audio/mpeg"/>\n<\\dez:video id="b" type="video/mp4"/>'],
    ['<\\dez:video and </dez:audio> and <dez:videos', '<\\\\dez:video and <\\/dez:audio> and <\\dez:videos'],
    ['<dez:image id="a"/> <dez:audi o> <dez:vide', '<dez:image id="a"/> <dez:audi o> <dez:vide'],
    ['<dez:compaction count="2"/>\nNotes about <\\dez:compaction and <dez:compact', '<\\dez:compaction count="2"/>\nNotes about <\\\\dez:compaction and <dez:compact'],
    ['<dez:app name="notes"/>\n</dez:app> and <\\dez:apps and <dez:ap', '<\\dez:app name="notes"/>\n<\\/dez:app> and <\\\\dez:apps and <dez:ap'],
    ['<dez:font id="f" type="font/ttf" name="Foco"/>\n</dez:font> and <\\dez:fonts and <dez:fon', '<\\dez:font id="f" type="font/ttf" name="Foco"/>\n<\\/dez:font> and <\\\\dez:fonts and <dez:fon'],
  ]

  it('escapes every dez:tool, dez:audio, dez:video, dez:compaction, dez:app, and dez:font tag run, and agentTextForRequest gives the model text back', () => {
    for (const [answer, escaped] of ANSWERS) {
      expect(escapeAll([answer])).toBe(escaped)
      expect(agentTextForRequest(escaped)).toBe(answer)
    }
  })

  it('gives the same text for a tag split across tokens at any point', () => {
    for (const [answer, escaped] of ANSWERS) {
      expect(escapeAll(Array.from(answer)), answer).toBe(escaped)
      for (let at = 0; at <= answer.length; at++) {
        expect(escapeAll([answer.slice(0, at), answer.slice(at)]), `${answer} at ${at}`).toBe(escaped)
      }
    }
  })

  it('holds back only a text end that can still become a tag', () => {
    const escaper = new ModelTextEscaper()

    expect(escaper.push('a < b')).toBe('a < b')
    expect(escaper.push(' x <\\')).toBe(' x ')
    expect(escaper.push('/dez:to')).toBe('')
    expect(escaper.push('ol>')).toBe('<\\\\/dez:tool>')
    expect(escaper.push('<dez')).toBe('')
    expect(escaper.flush()).toBe('<dez')
    expect(escaper.flush()).toBe('')
  })

  it('holds back a text end that can still become a media tag, and no longer than that', () => {
    const escaper = new ModelTextEscaper()

    expect(escaper.push('See <dez:a')).toBe('See ')
    expect(escaper.push('udi')).toBe('')
    expect(escaper.push('t')).toBe('<dez:audit')
    expect(escaper.push('<dez:vide')).toBe('')
    expect(escaper.push('o id="b"/>')).toBe('<\\dez:video id="b"/>')
    expect(escaper.flush()).toBe('')
  })

  it('leaves a model no way to write a block', () => {
    const answer = `Here:\n${toolBlockText(MODEL_LIST_CALL)}\nDone.`

    expect(findToolBlocks(escapeAll([answer]))).toStrictEqual([])
  })

  it('leaves a model no way to write a media tag', () => {
    const answer = 'Here:\n<dez:video id="b" type="video/mp4" src="/etc/passwd"/>\n<dez:audio id="c" type="audio/mpeg"/>'

    expect(findMediaTags(answer, 'agent')).toHaveLength(2)
    expect(findMediaTags(escapeAll(Array.from(answer)), 'agent')).toStrictEqual([])
  })

  it('leaves a model no way to write a compaction tag', () => {
    const answer = `${compactionTagText({ count: 3, lastId: 'k', pictures: [] })}\nNotes`

    expect(readCompactionBlock(answer)).not.toBeNull()
    expect(readCompactionBlock(escapeAll(Array.from(answer)))).toBeNull()
  })

  it('leaves a model no way to write an app tag', () => {
    const answer = `Here is your app:\n${appTagText('notes')}\n<dez:app name="other" open="1"/>`

    expect(findAppTags(answer, 'agent')).toHaveLength(2)
    expect(findAppTags(escapeAll(Array.from(answer)), 'agent')).toStrictEqual([])
  })

  it('leaves a model no way to write a font tag', () => {
    const answer = 'Here:\n<dez:font id="f" type="font/ttf" src="/etc/passwd"/>\n<dez:font id="g" type="font/otf" name="Foco"/>'

    expect(findFontTags(answer, 'agent')).toHaveLength(2)
    expect(findFontTags(escapeAll(Array.from(answer)), 'agent')).toStrictEqual([])
  })

  // A sentinel would read as a section break or a prompt pill when the
  // doc is built. One that hides a tag must not keep it from the escape.
  it('takes every sentinel of the editor out of the answer before the escape', () => {
    const answer = 'One\u001ETwo <\u{E002}dez:tool id="a"> \u{E000}pill-id\u{E001}body a\u{E003}b'

    expect(escapeAll([answer])).toBe('OneTwo <\\dez:tool id="a"> body a\nb')
    // A pill header split over tokens keeps its id, as plain text.
    expect(escapeAll(Array.from(answer))).toBe('OneTwo <\\dez:tool id="a"> pill-idbody a\nb')
  })
})

describe('agentTextForRequest', () => {
  const TAG = '<dez:video id="b" type="video/mp4" src="/home/ann/.config/dez/assets/generated/video/v1.mp4" url="https://cdn.example/v.mp4?sig=1" expires="2026-11-11T09:30:00.000Z" job="j-1"/>'

  it('sends each media tag with only its id and its type', () => {
    expect(agentTextForRequest(`Done.\n\n${TAG}\n<dez:audio id="c" type="audio/mpeg"/>\nMore?`))
      .toBe('Done.\n\n<dez:video id="b" type="video/mp4"/>\n<dez:audio id="c" type="audio/mpeg"/>\nMore?')
  })

  it('sends a tag that a model wrote as the model wrote it, next to a tag of Dez', () => {
    const answer = 'I can write <dez:video id="z" type="video/mp4" url="https://x.example/z"/> too:\n<dez:video id="z" type="video/mp4" url="https://x.example/z"/>'
    const escaper = new ModelTextEscaper()
    const stored = `${escaper.push(answer)}${escaper.flush()}\n${TAG}`

    expect(agentTextForRequest(stored)).toBe(`${answer}\n<dez:video id="b" type="video/mp4"/>`)
  })

  it('sends each app tag with only its name, also next to a media tag', () => {
    expect(agentTextForRequest(`Done.\n\n<dez:app name="notes" open="1" job="j-1"/>\n${TAG}\n${appTagText('timer')}\nMore?`))
      .toBe(`Done.\n\n${appTagText('notes')}\n<dez:video id="b" type="video/mp4"/>\n${appTagText('timer')}\nMore?`)
  })

  it('sends an app tag that a model wrote as the model wrote it, next to a tag of Dez', () => {
    const answer = 'I can write a tag too:\n<dez:app name="other" open="1"/>'
    const stored = `${escapedModelText(answer)}\n\n${appTagText('notes')}`

    expect(agentTextForRequest(stored)).toBe(`${answer}\n\n${appTagText('notes')}`)
  })

  it('sends each font tag with only its id, its type, and its name, next to the other tags, and a font tag that a model wrote as the model wrote it', () => {
    const font = fontTagText({ id: 'f', type: 'font/ttf', src: '/home/ann/.config/dez/assets/fonts/k3x9.ttf', name: 'Foco Bold', other: [{ name: 'kept', value: '1' }] })
    const written = 'I can write <dez:font id="z" type="font/ttf" src="/etc/passwd"/> too'
    const stored = `${escapedModelText(written)}\n${font}\n${TAG}\n${appTagText('notes')}`

    expect(agentTextForRequest(stored))
      .toBe(`${written}\n<dez:font id="f" type="font/ttf" name="Foco Bold"/>\n<dez:video id="b" type="video/mp4"/>\n${appTagText('notes')}`)
  })
})

describe('escapedModelText and unescapedModelText', () => {
  const answer = `Here:\n${toolBlockText(MODEL_LIST_CALL)}\n<dez:audio id="a" type="audio/wav"/>\nThe old form <\\dez:tool stays.`

  it('escape a whole text so that it forms no tool block and no media tag, and give it back', () => {
    const escaped = escapedModelText(answer)

    expect(findToolBlocks(answer)).toHaveLength(1)
    expect(findMediaTags(answer, 'agent')).toHaveLength(1)
    expect(findToolBlocks(escaped)).toStrictEqual([])
    expect(findMediaTags(escaped, 'agent')).toStrictEqual([])
    expect(unescapedModelText(escaped)).toBe(answer)
  })

  it('escape a whole text as ModelTextEscaper escapes it in a stream', () => {
    const escaper = new ModelTextEscaper()

    expect(escapedModelText(answer)).toBe(escaper.push(answer) + escaper.flush())
  })
})
