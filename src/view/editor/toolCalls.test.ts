import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, type WidgetType } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { compactionBlockText } from '../../model/chat/compaction'
import { bridgedInvoke, evalBlock, HIDDEN_CLIP_PATH, HIDDEN_IMAGE_PATH, hiddenClip, hiddenImage, invokeBlock, waitBlock } from '../../model/chat/testing'
import type { Role } from '../../model/chat/types'
import { toolBlockText, type ToolBlockData, type ToolBlockStatus } from '../../model/chat/toolBlocks'
import { displayNames } from '../../model/providers/testing'
import { jobStartedText, jobsWaitResults, jobsWaitText, type JobResult, type JobResultStatus } from '../../model/tools/jobs'
import { STOPPED_TOOL_RESULT } from '../../model/streams/toolRound'
import type { ToolArguments } from '../../model/tools/types'
import { PILL_OPEN, SECTION_SEP, sectionsField, setSectionsEffect, setSectionThinkingEffect } from '../thread/cmEditor'
import { setModelDisplayNamesEffect, setStreamingSectionEffect, streamingSectionField } from '../thread/modelChip'
import { PLAYER, RED, applyEdits, conversationEdits, createState as createThreadState, drawnDecorations, drawnWidgets, longConversation, sameAsNewState, withSectionModels } from './testing'
import { chipJob, intermediateLabel, intermediateSymbols, markdownToolCalls, renderedToolCalls, toolCallLabel, toolCallSummaries, type ChipJob, type IntermediateCall, type OwnJob } from './toolCalls'

function block(id: string, status: ToolBlockStatus = 'success', result = 'ok'): string {
  return toolBlockText({ id, name: 'model_list', status, arguments: { filter: 'gemini' }, result: status === 'running' ? '' : result })
}

/** A compaction block, the start of a compaction section. */
const COMPACTION_BLOCK = compactionBlockText({ count: 1, lastId: 'b', pictures: [] }, 'Notes')

/** A state whose doc is `texts`, one section each, with the roles of
 *  `roles` (section ids `s0`, `s1`, …). The first section is `user`, as
 *  its text starts with no compaction tag (`normalizeSectionModels` in
 *  cmEditor.ts). The line rules of the chips have their tests in
 *  `lineBlocks.test.ts`. */
function createState(texts: string[], roles: Role[], streaming: string | null = null): EditorState {
  return EditorState.create({
    doc: texts.join(`\n${SECTION_SEP}\n`),
    extensions: [
      sectionsField.init(() => roles.map((role, index) => ({ id: `s${index}`, role }))),
      streamingSectionField.init(() => streaming),
      markdownToolCalls(),
    ],
  })
}

/** The id, state, and source of each call that the editor shows. */
function shown(state: EditorState): [string, string, string][] {
  return renderedToolCalls(state).map((call) => [call.id, call.state, state.sliceDoc(call.from, call.to)])
}

/** The widget of each chip that `state` draws, in doc order. */
function chipWidgets(state: EditorState): WidgetType[] {
  return drawnWidgets(state).filter((widget) => 'call' in widget)
}

/** The names of the states of `changed` whose first chip CodeMirror would
 *  not draw again in place of the first chip of `base`: each has a
 *  difference that the compare of two chips does not see. */
function notDrawnAgain(base: EditorState, changed: Record<string, EditorState>): string[] {
  return Object.entries(changed).filter(([, state]) => chipWidgets(state)[0].eq(chipWidgets(base)[0])).map(([name]) => name)
}

describe('renderedToolCalls', () => {
  it('shows blocks of agent sections only, at their doc offsets', () => {
    const state = createState([`user\n${block('u')}`, `${block('a')}\nafter`, block('u2'), `before\n${block('b', 'error', 'boom')}`], ['user', 'agent', 'user', 'agent'])
    expect(shown(state)).toEqual([
      ['a', 'success', block('a')],
      ['b', 'error', block('b', 'error', 'boom')],
    ])
  })

  it('never pairs an opening line with a closing line of a later section', () => {
    const opening = block('a').split('\n')[0]
    const state = createState(['ask', opening, 'text\n</dez:tool>'], ['user', 'agent', 'agent'])
    expect(shown(state)).toEqual([])
  })

  it('leaves a block that holds a sentinel as text', () => {
    const state = createState(['ask', `<dez:tool id="a" name="model_list">\nx ${PILL_OPEN} y\n</dez:tool>`], ['user', 'agent'])
    expect(shown(state)).toEqual([])
  })

  it('shows a running block as running only in the streaming section', () => {
    const state = createState(['ask', block('a', 'running'), block('b', 'running')], ['user', 'agent', 'agent'], 's2')
    expect(shown(state).map(([id, callState]) => [id, callState])).toEqual([['a', 'interrupted'], ['b', 'running']])
    const ended = state.update({ effects: setStreamingSectionEffect.of(null) }).state
    expect(shown(ended).map(([id, callState]) => [id, callState])).toEqual([['a', 'interrupted'], ['b', 'interrupted']])
  })

  // Blocks of saved conversations: an older Dez had a limit of tool
  // rounds, which ran none of these calls, so nothing failed.
  it('shows a call that the round limit of an older Dez stopped as not run, with the limit of any release', () => {
    const state = createState(['ask', [
      block('a', 'error', 'Not run: the reply reached the limit of 40 tool rounds.'),
      block('b', 'error', 'Not run: the reply reached the limit of 20 tool rounds.'),
      block('c', 'error', STOPPED_TOOL_RESULT.content),
      block('d', 'success', 'Not run: the reply reached the limit of 40 tool rounds.'),
    ].join('\n')], ['user', 'agent'])

    expect(shown(state).map(([id, callState]) => [id, callState])).toEqual([['a', 'notRun'], ['b', 'notRun'], ['c', 'error'], ['d', 'success']])
  })

  it('shows and hides the chips when only the section roles change', () => {
    const state = createState(['ask', block('a')], ['user', 'user'])
    expect(shown(state)).toEqual([])
    const agent = state.update({ effects: setSectionsEffect.of([{ id: 's0', role: 'user' }, { id: 's1', role: 'agent' }]) }).state
    expect(shown(agent)).toEqual([['a', 'success', block('a')]])
    const user = agent.update({ effects: setSectionsEffect.of([{ id: 's0', role: 'user' }, { id: 's1', role: 'user' }]) }).state
    expect(shown(user)).toEqual([])
  })

  it('keeps the same array until a change can change the chips', () => {
    const state = createState(['ask', block('a')], ['user', 'agent'])
    const calls = renderedToolCalls(state)
    const moved = state.update({ selection: { anchor: 0 } }).state
    expect(renderedToolCalls(moved)).toBe(calls)
    const thought = moved.update({ effects: setSectionThinkingEffect.of({ sectionId: 's1', thinking: { text: 'hmm' } }) }).state
    expect(renderedToolCalls(thought)).toBe(calls)
    const typed = thought.update({ changes: { from: 0, insert: 'x' } }).state
    expect(renderedToolCalls(typed)).not.toBe(calls)
    expect(renderedToolCalls(typed)[0].from).toBe(calls[0].from + 1)
  })

  // The field reads again only the sections that a change gave a new
  // text or a new role, and takes the rest from what it kept. A chip of a
  // section can still change with a change of another section: the
  // result of its job, the assets of its job.
  it.each([
    ['a long conversation', false],
    ['a compacted conversation', true],
  ])('has, after each edit of %s, the calls of a new state, and draws what a new state draws', (_name, compacted) => {
    const { texts, roles } = longConversation({ jobs: 2, compacted })

    applyEdits(createThreadState(texts, roles), conversationEdits(compacted), sameAsNewState((state) => ({ calls: renderedToolCalls(state), drawn: drawnDecorations(state) })))
  })

  // CodeMirror keeps the chip DOM while the widget's `eq` holds: the time
  // that the final block of a slow call gets must draw a new chip.
  it('keeps the time of a block on its call, and draws a new chip when it changes, but not on an edit before it', () => {
    const timed = (durationMs?: number) => toolBlockText({ id: 'a', name: 'model_list', status: 'success', arguments: { filter: 'gemini' }, result: 'ok', ...(durationMs === undefined ? {} : { durationMs }) })
    const state = createState(['ask', timed()], ['user', 'agent'])
    const stamped = state.update({ changes: { from: state.doc.length - timed().length, to: state.doc.length, insert: timed(2500) } }).state
    const typed = stamped.update({ changes: { from: 0, insert: 'x' } }).state

    expect(renderedToolCalls(state)[0].durationMs).toBeUndefined()
    expect(renderedToolCalls(stamped)[0].durationMs).toBe(2500)
    expect(chipWidgets(stamped)[0].eq(chipWidgets(state)[0])).toBe(false)
    expect(chipWidgets(typed)[0].eq(chipWidgets(stamped)[0])).toBe(true)
  })
})

// CodeMirror keeps the DOM of a chip while `eq` of its widget holds, and
// asks on each doc change: a part that the compare does not read stays
// stale on the screen.
describe('the compare of two chips (ToolCallWidget.eq)', () => {
  const PICTURE = { file: 'f1.png', label: 'asset_view: the image @b.', width: 64, height: 48, bytes: 300 }
  const BASE: ToolBlockData = { id: 'a', name: 'model_list', status: 'success', arguments: { filter: 'gemini' }, result: 'ok', durationMs: 1200, pictures: [PICTURE], bridged: { calls: [bridgedInvoke('j-aaaa')], more: 0 } }

  /** A state whose one agent section is `text`, after a user section. */
  function reply(text: string, streaming = false): EditorState {
    return createState(['ask', text], ['user', 'agent'], streaming ? 's1' : null)
  }

  it('draws a new chip for a change of each part that the block gives the call', () => {
    const changed: Record<string, ToolBlockData> = {
      'the id': { ...BASE, id: 'b' },
      'the name': { ...BASE, name: 'model_invoke' },
      'the status': { ...BASE, status: 'error' },
      'an argument': { ...BASE, arguments: { filter: 'claude' } },
      'a new argument': { ...BASE, arguments: { filter: 'gemini', type: 'image' } },
      'the result': { ...BASE, result: 'ok.' },
      'the time': { ...BASE, durationMs: 1300 },
      'no time': { ...BASE, durationMs: undefined },
      'the file of a picture': { ...BASE, pictures: [{ ...PICTURE, file: 'f2.png' }] },
      'the label of a picture': { ...BASE, pictures: [{ ...PICTURE, label: 'asset_view: the image @c.' }] },
      'one more picture': { ...BASE, pictures: [PICTURE, { ...PICTURE, file: 'f2.png' }] },
      'no picture': { ...BASE, pictures: [] },
      'a tool call of the code': { ...BASE, bridged: { calls: [bridgedInvoke('j-aaaa', 1, 'A dog')], more: 0 } },
      'one more tool call of the code': { ...BASE, bridged: { calls: [bridgedInvoke('j-aaaa'), bridgedInvoke('j-bbbb', 2)], more: 0 } },
      'the count of the tool calls that the block left out': { ...BASE, bridged: { calls: [bridgedInvoke('j-aaaa')], more: 2 } },
    }
    const states = Object.fromEntries(Object.entries(changed).map(([name, data]) => [name, reply(toolBlockText(data))]))

    expect(notDrawnAgain(reply(toolBlockText(BASE)), states)).toStrictEqual([])
  })

  it('draws a new chip when the reply of a running call ends', () => {
    const state = reply(block('a', 'running'), true)
    const ended = state.update({ effects: setStreamingSectionEffect.of(null) }).state

    expect(renderedToolCalls(ended)[0].state).toBe('interrupted')
    expect(notDrawnAgain(state, { ended })).toStrictEqual([])
  })

  // The summary of a call tells it apart from the other calls of its
  // tool, so a new call can change the summary of an old one.
  it('draws a new chip when another call of the section changes its summary', () => {
    const prompt = (end: string) => toolBlockText({ id: end, name: 'model_list', status: 'success', arguments: { filter: `The very long shared start of a filter ${end}` }, result: 'ok' })
    const state = reply(prompt('one'))
    const two = state.update({ changes: { from: state.doc.length, insert: `\n${prompt('two')}` } }).state

    expect(renderedToolCalls(two)[0].summary).not.toBe(renderedToolCalls(state)[0].summary)
    expect(notDrawnAgain(state, { two })).toStrictEqual([])
  })

  it('keeps the chip of a call for a change that leaves each part of it: a new state, text before it, text after it, and a call after it', () => {
    const text = toolBlockText(BASE)
    const state = reply(text)
    const kept = {
      'a new state of the same doc': reply(text),
      'text before the chip': state.update({ changes: { from: 0, insert: 'more ' } }).state,
      'text after the chip': state.update({ changes: { from: state.doc.length, insert: '\nDone.' } }).state,
      'a call after the chip': state.update({ changes: { from: state.doc.length, insert: `\n${block('b')}` } }).state,
      'a chip that moves to a later section': createState(['ask', 'A reply.', 'more', text], ['user', 'agent', 'user', 'agent']),
    }

    expect(notDrawnAgain(state, kept)).toStrictEqual(Object.keys(kept))
  })

  // The open panel shows the job results of a call (`renderJobResults`).
  it('draws a new chip for a change of the job results of a call, and keeps it for an edit before it', () => {
    const start = invokeBlock('j-aaaa', { intermediate: false })
    const result: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'The cat is blue.', call: { number: 1, label: 'A cat' }, durationMs: 4200 }
    const waited = (each: JobResult) => reply(`${start}\n${waitBlock(jobsWaitText([each], 0))}`)
    const base = waited(result)
    const changed = {
      'no result': reply(start),
      'the status': waited({ ...result, status: 'failed' }),
      'the text': waited({ ...result, text: 'The cat is red.' }),
      'the time': waited({ ...result, durationMs: 5200 }),
      'no time': waited({ ...result, durationMs: undefined }),
    }
    const kept = {
      'a new state of the same doc': waited(result),
      'text before the chip': base.update({ changes: { from: 0, insert: 'more ' } }).state,
    }

    expect(notDrawnAgain(base, changed)).toStrictEqual([])
    expect(notDrawnAgain(base, kept)).toStrictEqual(Object.keys(kept))
  })

  // An intermediate call whose job finished gets no job results, and its
  // intermediate data tells only the status: the time is only in the own
  // job of the call.
  it('draws a new chip for a change of the result of the job that the call started', () => {
    const result: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'The cat is blue.', call: { number: 1, label: 'A cat' }, durationMs: 4200 }
    const waited = (each: JobResult) => reply(`${invokeBlock('j-aaaa')}\n${waitBlock(jobsWaitText([each], 0))}`)
    const changed = {
      'the time': waited({ ...result, durationMs: 5200 }),
      'no time': waited({ ...result, durationMs: undefined }),
    }

    expect(notDrawnAgain(waited(result), changed)).toStrictEqual([])
  })
})

describe('the intermediate data of a call (RenderedToolCall.intermediate)', () => {
  const INVOKE = invokeBlock('j-aaaa')

  function invoke(status: ToolBlockStatus, more: Record<string, unknown> = { is_intermediate: true }, result = 'The model studio/paint is not in the model list.'): string {
    return toolBlockText({ id: 'call_1', name: 'model_invoke', status, arguments: { model: 'studio/paint', prompt: 'A cat', ...more }, result: status === 'running' ? '' : result })
  }

  function waited(status: JobResultStatus, text: string): string {
    return waitBlock(jobsWaitText([{ id: 'j-aaaa', tool: 'model_invoke', status, text, call: { number: 1, label: 'A cat' } }], 0))
  }

  /** The intermediate data of the first chip of an agent section with the
   *  lines `lines`, which is the streaming section when `streams`. */
  function intermediate(lines: string[], streams = false): IntermediateCall | null {
    return renderedToolCalls(createState(['ask', lines.join('\n')], ['user', 'agent'], streams ? 's1' : null))[0].intermediate
  }

  /** A state of the sections `texts`: a user section first, then agent
   *  and user sections in turn. */
  function turns(texts: string[]): EditorState {
    return createState(texts, texts.map((_, index): Role => (index % 2 === 0 ? 'user' : 'agent')))
  }

  it('holds the hidden assets of the job that the call started, in doc order', () => {
    const call = intermediate([INVOKE, '', hiddenClip('j-aaaa'), '', hiddenImage('j-aaaa'), '', 'Done.'])

    expect(call).toMatchObject({ jobIds: ['j-aaaa'], text: '', status: null })
    expect(call?.assets.map((asset) => asset.kind === 'image' ? ['image', asset.id, asset.path] : [asset.kind === 'clip' ? asset.tag.kind : 'font', asset.tag.id, asset.tag.src])).toStrictEqual([
      ['audio', 'c', HIDDEN_CLIP_PATH],
      ['image', 'b', HIDDEN_IMAGE_PATH],
    ])
  })

  it('gives each call only the assets of its own job', () => {
    const state = createState(['ask', [INVOKE, invokeBlock('j-bbbb', { id: 'call_2' }), '', hiddenImage('j-bbbb', 'c'), '', hiddenImage('j-aaaa')].join('\n')], ['user', 'agent'])

    expect(renderedToolCalls(state).map((call) => call.intermediate?.assets.map((asset) => asset.kind === 'image' && asset.id))).toStrictEqual([['b'], ['c']])
  })

  it('holds no doc offset, so that a token before the chip changes nothing of it', () => {
    const state = createState(['ask', [INVOKE, '', hiddenClip('j-aaaa'), '', hiddenImage('j-aaaa')].join('\n')], ['user', 'agent'])
    const typed = state.update({ changes: { from: 0, insert: 'more ' } }).state

    expect(renderedToolCalls(typed)[0].intermediate).toStrictEqual(renderedToolCalls(state)[0].intermediate)
  })

  it('marks a call with is_intermediate that runs, or that started a job, with nothing to show yet', () => {
    expect(intermediate([invoke('running')], true)).toStrictEqual({ jobIds: [], assets: [], text: '', status: null })
    expect(intermediate([INVOKE])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: null })
  })

  it('holds the text of a finished job that made no asset', () => {
    expect(intermediate([INVOKE, waited('finished', 'The cat is blue.\nIt sleeps.')])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: 'The cat is blue.\nIt sleeps.', status: 'finished' })
    // A job with no output.
    expect(intermediate([INVOKE, waited('finished', '')])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: 'finished' })
  })

  it('holds no text for a job with a hidden asset, and none of the lines that name its assets', () => {
    expect(intermediate([INVOKE, waited('finished', 'Made the image @b.'), '', hiddenImage('j-aaaa')])).toMatchObject({ text: '', status: 'finished' })
    // The asset is gone (its trash), and its line stays in the result.
    expect(intermediate([INVOKE, waited('finished', 'Made the image @b.')])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: 'finished' })
  })

  it('holds the status of a job that failed or timed out, with no text: the Result of jobs_wait shows the error', () => {
    expect(intermediate([INVOKE, waited('failed', 'The provider refused the prompt.')])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: 'failed' })
    expect(intermediate([INVOKE, waited('timed out', 'No answer.')])).toMatchObject({ text: '', status: 'timed out' })
  })

  it('holds the assets and the result that a later reply gave for its job, past a user section', () => {
    const [chip, wait] = renderedToolCalls(turns(['ask', [INVOKE, '', 'Working.'].join('\n'), 'Go on.', [waited('finished', 'Made the image @b.'), '', hiddenClip('j-aaaa'), '', hiddenImage('j-aaaa')].join('\n')]))

    expect(chip.intermediate).toMatchObject({ jobIds: ['j-aaaa'], text: '', status: 'finished' })
    expect(chip.intermediate?.assets.map((asset) => asset.kind === 'image' ? ['image', asset.id] : [asset.kind === 'clip' ? asset.tag.kind : 'font', asset.tag.id])).toStrictEqual([['audio', 'c'], ['image', 'b']])
    expect(wait.intermediate).toBeNull()
  })

  it('holds the text and the status of the result that a later reply gave for its job', () => {
    const later = (wait: string) => renderedToolCalls(turns(['ask', INVOKE, 'Go on.', wait]))[0].intermediate

    expect(later(waited('finished', 'The cat is blue.'))).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: 'The cat is blue.', status: 'finished' })
    expect(later(waited('failed', 'The provider refused the prompt.'))).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: 'failed' })
  })

  it('gives the assets and the result of a job id that two replies started to the chip of the nearest one', () => {
    const later = [waited('finished', 'Made the image @b.'), '', hiddenImage('j-aaaa')].join('\n')
    const state = turns(['ask', INVOKE, 'Again.', invokeBlock('j-aaaa', { id: 'call_2' }), 'Go on.', later])

    expect(renderedToolCalls(state).map((call) => [call.id, call.intermediate?.assets.length ?? null, call.intermediate?.status ?? null])).toStrictEqual([
      ['call_1', 0, null],
      ['call_2', 1, 'finished'],
      ['call_w', null, null],
    ])
  })

  it('is null for a call that started no job: a failed call, an interrupted one, and one without is_intermediate', () => {
    expect(intermediate([invoke('error')])).toBeNull()
    expect(intermediate([invoke('running')])).toBeNull()
    expect(intermediate([invoke('running', {})], true)).toBeNull()
    expect(intermediate([invoke('running', { is_intermediate: false })], true)).toBeNull()
    expect(intermediate([block('a')])).toBeNull()
  })

  it('is null for a call that shows its assets: a job with no hidden asset and no is_intermediate', () => {
    const shown = toolBlockText({ id: 'call_1', name: 'model_invoke', status: 'success', arguments: { model: 'studio/paint', prompt: 'A cat' }, result: jobStartedText('j-aaaa', 1) })

    expect(intermediate([shown, waited('finished', 'Made the image @b.')])).toBeNull()
  })

  function video(status: ToolBlockStatus, command: string, parameters: Record<string, unknown>, more: Record<string, boolean> = {}): string {
    const args = { command, parameters: JSON.stringify(parameters), ...more }
    return toolBlockText({ id: 'call_1', name: 'video', status, arguments: args, result: status === 'running' ? '' : jobStartedText('j-aaaa', 1) })
  }

  it('marks a join_clips or ffmpeg call of the video tool whose parameters have is_intermediate, and holds the assets of its job', () => {
    expect(intermediate([video('running', 'ffmpeg', { arguments: '-i @c cut.mp4', is_intermediate: true })], true)).toStrictEqual({ jobIds: [], assets: [], text: '', status: null })
    expect(intermediate([video('success', 'join_clips', { clips: '@c @d', is_intermediate: true })])).toStrictEqual({ jobIds: ['j-aaaa'], assets: [], text: '', status: null })

    const call = intermediate([video('success', 'ffmpeg', { arguments: '-i @c cut.mp4', is_intermediate: true }), '', hiddenClip('j-aaaa', 'e', 'video')])
    expect(call?.assets.map((asset) => asset.kind === 'clip' && [asset.tag.kind, asset.tag.id])).toStrictEqual([['video', 'e']])
  })

  it('is null for a video call that asks to hide nothing: no is_intermediate, the flag next to command, and ffprobe, which takes no flag', () => {
    expect(intermediate([video('success', 'join_clips', { clips: '@c @d' })])).toBeNull()
    expect(intermediate([video('running', 'ffmpeg', { arguments: '-i @c cut.mp4' }, { is_intermediate: true })], true)).toBeNull()
    expect(intermediate([video('running', 'ffprobe', { arguments: '@c', is_intermediate: true })], true)).toBeNull()
  })

  // The code of a `js_eval` call started the jobs: its chip is the only
  // one that the reply has for them.
  it('holds for a js_eval call the hidden assets of each job that a tool call of its code started', () => {
    const code = evalBlock([bridgedInvoke('j-aaaa'), bridgedInvoke('j-bbbb', 2)])
    const call = intermediate([code, '', hiddenClip('j-bbbb'), '', hiddenImage('j-aaaa')])

    expect(call).toMatchObject({ jobIds: ['j-aaaa', 'j-bbbb'], text: '' })
    expect(call?.assets.map((asset) => asset.kind === 'image' ? ['image', asset.id] : [asset.kind === 'clip' ? asset.tag.kind : 'font', asset.tag.id])).toStrictEqual([['audio', 'c'], ['image', 'b']])
  })

  it('is null for a js_eval call that hides nothing: its jobs made no asset yet, or only text', () => {
    const code = evalBlock([bridgedInvoke('j-aaaa')])

    expect(intermediate([code])).toBeNull()
    expect(intermediate([code, waited('finished', 'The cat is blue.')])).toBeNull()
  })

  // A `model_invoke` job writes the model that it called as the model mark
  // of its assets; an asset of a Dez tool has a tool mark and no model.
  it('labels each hidden asset by its model mark, never by the model of the reply, and follows the names', () => {
    const doc = [INVOKE, '', hiddenImage('j-aaaa', 'b', { providerId: 'studio', modelId: 'paint' }), '', hiddenImage('j-aaaa', 'c')].join('\n')
    const state = withSectionModels(createThreadState(['ask', doc], ['user', 'agent']), [undefined, { providerId: 'mock', modelId: 'alpha' }])
    const named = state.update({ effects: setModelDisplayNamesEffect.of(displayNames({ 'studio/paint': 'Paint Pro', 'mock/alpha': 'Alpha One' })) }).state
    const labels = (each: EditorState) => renderedToolCalls(each)[0].intermediate?.assets.map((asset) => asset.kind === 'font' ? null : asset.model?.name ?? null)

    expect(labels(state)).toStrictEqual(['paint', null])
    expect(labels(named)).toStrictEqual(['Paint Pro', null])
  })

  // The chip shows the count and the types of the hidden assets, and its
  // open panel the assets and the text.
  it('draws a new chip for a change of each part of the intermediate data, and keeps it for a change of none', () => {
    const clip = hiddenClip('j-aaaa')
    const image = hiddenImage('j-aaaa', 'b', { providerId: 'studio', modelId: 'paint' })
    const made = (lines: string[]) => createThreadState(['ask', [INVOKE, ...lines].join('\n')], ['user', 'agent'])
    const base = made(['', clip, '', image])
    const changed = {
      'no asset': made([]),
      'one asset less': made(['', clip]),
      'one asset more': made(['', clip, '', image, '', hiddenImage('j-aaaa', 'd')]),
      'the other order': made(['', image, '', clip]),
      'the file of the image': made(['', clip, '', image.replace('one.png', 'two.png')]),
      'the id of the image': made(['', clip, '', hiddenImage('j-aaaa', 'd', { providerId: 'studio', modelId: 'paint' })]),
      'the model of the image': made(['', clip, '', hiddenImage('j-aaaa', 'b', { providerId: 'studio', modelId: 'draw' })]),
      'the name of the model of the image': base.update({ effects: setModelDisplayNamesEffect.of(displayNames({ 'studio/paint': 'Paint Pro' })) }).state,
      'the file of the clip': made(['', clip.replace('one.wav', 'two.wav'), '', image]),
      'the web address of the clip': made(['', clip.replace('clips.example/one.wav', 'clips.example/two.wav'), '', image]),
      'the expiry of the clip': made(['', clip.replace('2026-11-14', '2026-11-15'), '', image]),
      'the id of the clip': made(['', hiddenClip('j-aaaa', 'd'), '', image]),
      'the kind of the clip': made(['', hiddenClip('j-aaaa', 'c', 'video'), '', image]),
    }
    const text = (status: JobResultStatus, result: string) => made([waited(status, result)])
    const results = {
      'the text of the job': text('finished', 'The cat is red.'),
      'the status of the job': text('failed', 'The cat is blue.'),
      'no result of the job': made([]),
    }

    expect(notDrawnAgain(base, changed)).toStrictEqual([])
    expect(notDrawnAgain(text('finished', 'The cat is blue.'), results)).toStrictEqual([])
    expect(notDrawnAgain(text('failed', 'No answer.'), { 'the other status with no text': text('timed out', 'No answer.') })).toStrictEqual([])
    expect(notDrawnAgain(base, { 'a new state': made(['', clip, '', image]), 'text after the assets': made(['', clip, '', image, '', 'Done.']) })).toStrictEqual(['a new state', 'text after the assets'])
  })
})

describe('the job results of a call (RenderedToolCall.jobResults)', () => {
  const START = invokeBlock('j-aaaa', { intermediate: false })
  const cat: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'The cat is blue.', call: { number: 1, label: 'A cat' }, durationMs: 4200 }
  const dog: JobResult = { id: 'j-bbbb', tool: 'model_invoke', status: 'failed', text: 'The provider refused the prompt.', call: { number: 2, label: 'A dog' } }

  /** The id and the job results of each chip of a state of the sections
   *  `texts`: a user section first, then agent and user sections in
   *  turn. */
  function results(texts: string[]): [string, readonly JobResult[]][] {
    const state = createState(texts, texts.map((_, index): Role => (index % 2 === 0 ? 'user' : 'agent')))
    return renderedToolCalls(state).map((call) => [call.id, call.jobResults])
  }

  it('gives the chip of a call that started a job the result of a jobs_wait block, with the time that its part tells', () => {
    expect(results(['ask', `${START}\n${waitBlock(jobsWaitText([cat], 0))}`])).toStrictEqual([
      ['call_1', [{ ...cat, waitCallId: 'call_w' }]],
      ['call_w', []],
    ])
  })

  it('gives none while no jobs_wait block holds a result of the job', () => {
    expect(results(['ask', START])).toStrictEqual([['call_1', []]])
    expect(results(['ask', `${START}\n${waitBlock(jobsWaitText([dog], 1))}`])).toStrictEqual([['call_1', []], ['call_w', []]])
  })

  it('gives the result that a later reply gave, past a user section', () => {
    expect(results(['ask', START, 'Go on.', waitBlock(jobsWaitText([cat], 0))])).toStrictEqual([
      ['call_1', [{ ...cat, waitCallId: 'call_w' }]],
      ['call_w', []],
    ])
  })

  it('gives a js_eval call the result of each job of its code, in start order', () => {
    const code = evalBlock([bridgedInvoke('j-aaaa'), bridgedInvoke('j-bbbb', 2)])

    expect(results(['ask', `${code}\n${waitBlock(jobsWaitText([dog, cat], 0))}`])).toStrictEqual([
      ['call_e', [{ ...cat, waitCallId: 'call_w' }, { ...dog, waitCallId: 'call_w' }]],
      ['call_w', []],
    ])
  })

  // Its own part shows what a finished job made
  // (`RenderedToolCall.intermediate`), but not the error of a job that did
  // not finish.
  it('gives an intermediate call only the results of the jobs that did not finish', () => {
    const failed: JobResult = { ...dog, id: 'j-aaaa' }

    expect(results(['ask', `${invokeBlock('j-aaaa')}\n${waitBlock(jobsWaitText([cat], 0))}`])).toStrictEqual([['call_1', []], ['call_w', []]])
    expect(results(['ask', `${invokeBlock('j-aaaa')}\n${waitBlock(jobsWaitText([failed], 0))}`])).toStrictEqual([
      ['call_1', [{ ...failed, waitCallId: 'call_w' }]],
      ['call_w', []],
    ])
  })
})

describe('the job that a call started (RenderedToolCall.ownJob)', () => {
  const START = invokeBlock('j-aaaa')
  const cat: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'The cat is blue.', call: { number: 1, label: 'A cat' }, durationMs: 4200 }

  /** The id and the own job of each chip of a reply of the text `text`. */
  function ownJobs(text: string): [string, OwnJob | null][] {
    return renderedToolCalls(createState(['ask', text], ['user', 'agent'])).map((call) => [call.id, call.ownJob])
  }

  it('gives a call that started a job its id, and the status and the time of its result once a jobs_wait block gives it', () => {
    expect(ownJobs(START)).toStrictEqual([['call_1', { id: 'j-aaaa', status: null, durationMs: null }]])
    expect(ownJobs(`${START}\n${waitBlock(jobsWaitText([cat], 0))}`)).toStrictEqual([
      ['call_1', { id: 'j-aaaa', status: 'finished', durationMs: 4200 }],
      ['call_w', null],
    ])
    expect(ownJobs(`${START}\n${waitBlock(jobsWaitText([{ ...cat, status: 'timed out', durationMs: undefined }], 0))}`)[0]).toStrictEqual(['call_1', { id: 'j-aaaa', status: 'timed out', durationMs: null }])
  })

  // The chip of the js_eval call shows the jobs of its code under Job
  // result; its time is the time of its own run.
  it('gives none to a js_eval call for the jobs of the tool calls of its code, also when the code returned the start text of one', () => {
    const returned = toolBlockText({ id: 'call_e', name: 'js_eval', status: 'success', arguments: { code: 'return 1' }, result: jobStartedText('j-aaaa', 1), bridged: { calls: [bridgedInvoke('j-aaaa')], more: 0 } })

    expect(ownJobs(evalBlock([bridgedInvoke('j-aaaa')]))).toStrictEqual([['call_e', null]])
    expect(ownJobs(returned)).toStrictEqual([['call_e', null]])
  })

  it('gives a js_eval call whose code ran on as a job that job', () => {
    const ranOn = toolBlockText({ id: 'call_e', name: 'js_eval', status: 'success', arguments: { code: 'return 1' }, result: jobStartedText('j-cccc', 1), durationMs: 1000 })

    expect(ownJobs(ranOn)).toStrictEqual([['call_e', { id: 'j-cccc', status: null, durationMs: null }]])
  })

  it('gives none to a call that started no job', () => {
    expect(ownJobs(block('a'))).toStrictEqual([['a', null]])
    expect(ownJobs(block('a', 'error', 'No model has the id "p/m".'))).toStrictEqual([['a', null]])
  })
})

describe('what the chip of a call shows of its job (chipJob)', () => {
  const T = 1_000_000
  const OWN: OwnJob = { id: 'j-aaaa', status: null, durationMs: null }
  const runs = (run: { endedAt: number | null, status: 'running' | JobResultStatus }) => new Map([['j-aaaa', { startedAt: T, ...run }]])

  it('counts the time of a job that runs from its row, from the first second on', () => {
    expect(chipJob(OWN, runs({ endedAt: null, status: 'running' }), T + 999)).toStrictEqual({ status: 'running', time: null })
    expect(chipJob(OWN, runs({ endedAt: null, status: 'running' }), T + 2500)).toStrictEqual({ status: 'running', time: { ms: 2500, live: true } })
  })

  it('keeps the time that an ended job ran, from its row, before a reply reads its result', () => {
    expect(chipJob(OWN, runs({ endedAt: T + 4200, status: 'failed' }), T + 60_000)).toStrictEqual({ status: 'failed', time: { ms: 4200, live: false } })
  })

  it('takes the result in the doc over the row, and the time of the row when the result tells none', () => {
    const running = runs({ endedAt: null, status: 'running' })

    expect(chipJob({ ...OWN, status: 'finished', durationMs: 4200 }, running, T + 9000)).toStrictEqual({ status: 'finished', time: { ms: 4200, live: false } })
    expect(chipJob({ ...OWN, status: 'timed out' }, runs({ endedAt: T + 3000, status: 'timed out' }), T + 9000)).toStrictEqual({ status: 'timed out', time: { ms: 3000, live: false } })
    expect(chipJob({ ...OWN, status: 'finished' }, new Map(), T)).toStrictEqual({ status: 'finished', time: null })
  })

  it('shows no time for a job that ran less than a second', () => {
    expect(chipJob({ ...OWN, status: 'finished', durationMs: 400 }, new Map(), T)).toStrictEqual({ status: 'finished', time: null })
  })

  // The part of a result tells the time in words, which round it: 950 ms
  // is "1.0 seconds" there.
  it('shows the same time of an ended job before and after its result comes into the doc', () => {
    for (const ms of [949, 950, 999, 1000, 4213, 59_960, 3_599_999]) {
      const ended = runs({ endedAt: T + ms, status: 'finished' })
      const [result] = jobsWaitResults(jobsWaitText([{ id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'ok', call: { number: 1, label: '' }, durationMs: ms }], 0))
      const inDoc: OwnJob = { ...OWN, status: 'finished', durationMs: result.durationMs ?? null }

      expect(chipJob(OWN, ended, T + ms).time, `${ms} ms`).toStrictEqual(chipJob(inDoc, ended, T + ms).time)
    }
  })

  // A cancelled job has no row, and nor has a job of an earlier start of
  // Dez that no jobs_wait block gave the result of.
  it('tells nothing of a job with no row and no result', () => {
    expect(chipJob(OWN, new Map(), T)).toStrictEqual({ status: null, time: null })
  })
})

describe('the spacing of the chip lines', () => {
  const SPACE = '(the space of a blank line)'
  const COLLAPSED = '(a blank line of no height)'

  /** The lines of `state` as the editor spaces them, top to bottom: a chip
   *  as `chip <id>`, `SPACE` where the line of a chip has extra space,
   *  `COLLAPSED` for a blank line that takes no height, and any other line
   *  as its text. Read from the decorations that the editor draws. */
  function rows(state: EditorState): string[] {
    const classes = new Map<number, string[]>()
    for (const source of state.facet(EditorView.decorations)) {
      if (typeof source === 'function') continue
      for (const cursor = source.iter(); cursor.value; cursor.next()) {
        const name: unknown = cursor.value.spec.class
        if (typeof name === 'string') classes.set(cursor.from, [...(classes.get(cursor.from) ?? []), name])
      }
    }
    const calls = renderedToolCalls(state)
    const result: string[] = []
    for (let pos = 0; pos <= state.doc.length;) {
      const line = state.doc.lineAt(pos)
      const call = calls.find(({ from }) => from === line.from)
      const names = classes.get(line.from) ?? []
      if (names.includes('dez-tool-call-line--after-content')) result.push(SPACE)
      result.push(call ? `chip ${call.id}` : names.includes('dez-tool-call-gap') ? COLLAPSED : line.text)
      if (names.includes('dez-tool-call-line--before-content')) result.push(SPACE)
      pos = (call ? call.to : line.to) + 1
    }
    return result
  }

  /** `rows` of an agent section with the lines `lines`, after a user
   *  section; the rows of the agent section only. `caret` puts a caret at
   *  the start of that line of the agent section (0 is its first). */
  function agentRows(lines: string[], caret?: number): string[] {
    let state = createState(['ask', lines.join('\n')], ['user', 'agent'])
    const start = state.doc.length - lines.join('\n').length
    if (caret !== undefined) state = state.update({ selection: { anchor: start + lines.slice(0, caret).join('\n').length + (caret > 0 ? 1 : 0) } }).state
    return rows(state).slice(2)
  }

  it('gives the chips of one group no extra space', () => {
    expect(agentRows([block('a'), block('b'), block('c')])).toEqual(['chip a', 'chip b', 'chip c'])
  })

  it('gives the blank lines between two chips no height', () => {
    expect(agentRows([block('a'), '', block('b'), block('c'), '', ' \t', block('d')])).toEqual([
      'chip a', COLLAPSED, 'chip b', 'chip c', COLLAPSED, COLLAPSED, 'chip d',
    ])
  })

  it('gives a chip the space of a blank line next to content on a line that touches it', () => {
    expect(agentRows(['before', block('a'), 'after'])).toEqual(['before', SPACE, 'chip a', SPACE, 'after'])
    expect(agentRows(['before', block('a'), block('b'), '', block('c'), 'after'])).toEqual([
      'before', SPACE, 'chip a', 'chip b', COLLAPSED, 'chip c', SPACE, 'after',
    ])
    expect(agentRows([RED, block('a'), PLAYER])).toEqual([RED, SPACE, 'chip a', SPACE, PLAYER])
  })

  it('leaves a chip with a blank line between it and content as it is', () => {
    expect(agentRows(['before', '', block('a'), ' ', 'after'])).toEqual(['before', '', 'chip a', ' ', 'after'])
    expect(agentRows([block('a'), '', 'between', '', block('b')])).toEqual(['chip a', '', 'between', '', 'chip b'])
    expect(agentRows([block('a'), '', 'between', block('b')])).toEqual(['chip a', '', 'between', SPACE, 'chip b'])
  })

  it('gives no space at the start and the end of a section, and keeps the blank lines there', () => {
    expect(agentRows([block('a')])).toEqual(['chip a'])
    expect(agentRows(['', block('a'), ''])).toEqual(['', 'chip a', ''])
    const sections = createState(['ask', block('a'), `${block('b')}\n`, 'next'], ['user', 'agent', 'agent', 'user'])
    expect(rows(sections)).toEqual(['ask', SECTION_SEP, 'chip a', SECTION_SEP, 'chip b', '', SECTION_SEP, 'next'])
  })

  it('counts a block that stays text as content', () => {
    const pillBlock = `<dez:tool id="p" name="model_list">\nx ${PILL_OPEN} y\n</dez:tool>`
    expect(agentRows([block('a'), pillBlock, block('b')])).toEqual(['chip a', SPACE, ...pillBlock.split('\n'), SPACE, 'chip b'])
    const user = createState(['ask', ['before', block('a'), '', block('b')].join('\n')], ['user', 'user'])
    expect(rows(user)).toEqual(['ask', SECTION_SEP, 'before', ...block('a').split('\n'), '', ...block('b').split('\n')])
  })

  it('shows a blank line between two chips while a caret is on it', () => {
    const lines = [block('a'), '', '', block('b')]
    expect(agentRows(lines, 1)).toEqual(['chip a', '', COLLAPSED, 'chip b'])
    expect(agentRows(lines, 2)).toEqual(['chip a', COLLAPSED, '', 'chip b'])
    expect(agentRows(lines, 3)).toEqual(['chip a', COLLAPSED, COLLAPSED, 'chip b'])
    // A selection that is not empty draws no caret.
    const state = createState(['ask', lines.join('\n')], ['user', 'agent'])
    const selected = state.update({ selection: EditorSelection.single(0, state.doc.length - block('b').length - 1) }).state
    expect(rows(selected).slice(2)).toEqual(['chip a', COLLAPSED, COLLAPSED, 'chip b'])
  })

  it('gives the line of a hidden asset, and the blank line that goes with it, no height', () => {
    const invoke = invokeBlock('j-aaaa')
    const image = hiddenImage('j-aaaa')
    const clip = hiddenClip('j-aaaa')

    expect(agentRows([invoke, '', image, '', 'Done.'])).toEqual(['chip call_1', COLLAPSED, COLLAPSED, '', 'Done.'])
    expect(agentRows([invoke, '', clip, '', image, '', 'Done.'])).toEqual(['chip call_1', COLLAPSED, COLLAPSED, COLLAPSED, COLLAPSED, '', 'Done.'])
    expect(agentRows(['Wait.', invoke, '', 'Done.', '', image])).toEqual(['Wait.', SPACE, 'chip call_1', '', 'Done.', COLLAPSED, COLLAPSED])
    // With no chip of its job, the asset shows at its own place.
    expect(agentRows([block('a'), '', image, '', 'Done.'])).toEqual(['chip a', '', image, '', 'Done.'])
  })

  it('takes a hidden asset as a blank line: chips with only such lines between them stay close together', () => {
    const invoke = invokeBlock('j-aaaa')
    const image = hiddenImage('j-aaaa')

    expect(agentRows([invoke, '', image, block('b')])).toEqual(['chip call_1', COLLAPSED, COLLAPSED, 'chip b'])
    expect(agentRows([invoke, '', image, '', block('b'), 'Done.'])).toEqual(['chip call_1', COLLAPSED, COLLAPSED, COLLAPSED, 'chip b', SPACE, 'Done.'])
    // The blank line keeps the chip as far from the text as with no asset.
    expect(agentRows([invoke, '', image, 'Done.'])).toEqual(['chip call_1', '', COLLAPSED, 'Done.'])
  })

  it('shows the line of a hidden asset while a caret is on it', () => {
    const image = hiddenImage('j-aaaa')
    const lines = [invokeBlock('j-aaaa'), '', image, '', 'Done.']

    expect(agentRows(lines, 2)).toEqual(['chip call_1', COLLAPSED, image, '', 'Done.'])
    expect(agentRows(lines, 1)).toEqual(['chip call_1', '', COLLAPSED, '', 'Done.'])
    expect(agentRows(lines, 4)).toEqual(['chip call_1', COLLAPSED, COLLAPSED, '', 'Done.'])
  })

  it('gives a chip right after the compaction block no space above: the lines of the block are out of view', () => {
    const compacted = (reply: string[]) => rows(createState([[COMPACTION_BLOCK, ...reply].join('\n'), 'ask'], ['agent', 'user']))
    const blockRows = COMPACTION_BLOCK.split('\n')

    expect(compacted([block('a'), 'Done.'])).toEqual([...blockRows, 'chip a', SPACE, 'Done.', SECTION_SEP, 'ask'])
    expect(compacted(['Working.', block('a'), 'Done.'])).toEqual([...blockRows, 'Working.', SPACE, 'chip a', SPACE, 'Done.', SECTION_SEP, 'ask'])
  })

  // Each agent section takes its own hidden assets from the list of the
  // whole doc, which is in doc order.
  it('reads for each agent section only its own hidden assets, past a section with a hidden asset and no chip', () => {
    const first = [invokeBlock('j-aaaa'), '', hiddenImage('j-aaaa'), 'Done.']
    const later = [hiddenImage('j-aaaa', 'd'), '', 'More of the first job.']
    const second = ['Wait.', invokeBlock('j-bbbb', { number: 2 }), '', hiddenClip('j-bbbb', 'e'), '', block('b'), hiddenImage('j-bbbb', 'f'), 'End.']
    const state = createState(['ask', first.join('\n'), 'more', later.join('\n'), 'go on', second.join('\n')], ['user', 'agent', 'user', 'agent', 'user', 'agent'])

    expect(rows(state)).toEqual([
      'ask', SECTION_SEP,
      'chip call_1', '', COLLAPSED, 'Done.', SECTION_SEP,
      'more', SECTION_SEP,
      COLLAPSED, COLLAPSED, 'More of the first job.', SECTION_SEP,
      'go on', SECTION_SEP,
      'Wait.', SPACE, 'chip call_2', COLLAPSED, COLLAPSED, COLLAPSED, 'chip b', COLLAPSED, 'End.',
    ])
  })
})

describe('toolCallSummaries', () => {
  function summary(name: string, args: ToolArguments): string {
    return toolCallSummaries([{ name, arguments: args }])[0]
  }

  it('shows each argument in its order: a text in quotes on one line, a number with its name, a true switch by its name', () => {
    expect(summary('model_list', {})).toBe('')
    expect(summary('model_list', { filter: '  gem\n\tini ', other: 'x' })).toBe('"gem ini" "x"')
    expect(summary('model_invoke', { model: 'studio/paint', prompt: 'a cat', timeout_seconds: 600 })).toBe('"studio/paint" "a cat" timeout_seconds=600')
    expect(summary('jobs_wait', { all: true })).toBe('all')
  })

  it('leaves out a blank text, a false switch, and is_intermediate, which the chip tells by its own part', () => {
    expect(summary('jobs_wait', { all: false, jobs: ' ' })).toBe('')
    expect(summary('model_invoke', { model: 'studio/paint', is_intermediate: true })).toBe('"studio/paint"')
  })

  it('shows the subcommand of a subcommand tool as a word, then its parameters', () => {
    expect(summary('video', { command: 'join_clips', parameters: '{"clips":"@i @k","is_intermediate":true}' })).toBe('join_clips "@i @k"')
    expect(summary('video', { command: 'help', parameters: 'join_clips' })).toBe('help "join_clips"')
    expect(summary('video', { command: 'help' })).toBe('help')
  })

  it('cuts a long text at 40 characters, the ellipsis included', () => {
    expect(summary('model_list', { filter: 'a'.repeat(40) })).toBe(`"${'a'.repeat(40)}"`)
    expect(summary('model_list', { filter: 'a'.repeat(41) })).toBe(`"${'a'.repeat(39)}…"`)
    expect(summary('model_list', { filter: '😀'.repeat(41) })).toBe(`"${'😀'.repeat(39)}…"`)
  })

  it('shows a text that starts as the same argument of another call of the tool from the word where the two differ', () => {
    const start = 'Animated music video. The young woman '
    const calls: { name: string, arguments: ToolArguments }[] = [
      { name: 'model_invoke', arguments: { model: 'v/seedance', prompt: `${start}walks into the rain at night` } },
      { name: 'model_invoke', arguments: { model: 'v/seedance', prompt: `${start}waves from the train` } },
      { name: 'model_invoke', arguments: { model: 'v/seedance', prompt: 'A short text' } },
      { name: 'model_list', arguments: { filter: `${start}dances` } },
    ]

    expect(toolCallSummaries(calls)).toEqual([
      '"v/seedance" "…walks into the rain at night"',
      '"v/seedance" "…waves from the train"',
      '"v/seedance" "A short text"',
      // A call of another tool is no match.
      `"${`${start}dances`.slice(0, 39)}…"`,
    ])
  })

  it('shows a text from its start when the shared start is short or the texts are the same', () => {
    const calls = [
      { name: 'model_invoke', arguments: { model: 'v/seedance', prompt: 'A cat on a roof at noon' } },
      { name: 'model_invoke', arguments: { model: 'v/seedance', prompt: 'A cat on a boat at noon' } },
    ]

    expect(toolCallSummaries(calls)).toEqual(['"v/seedance" "A cat on a roof at noon"', '"v/seedance" "A cat on a boat at noon"'])
  })

  it('shows nothing for a tool that Dez does not have', () => {
    expect(summary('crop_scale_image', { image: 'a', width: '10' })).toBe('')
    expect(summary('Model_List', { filter: 'gemini' })).toBe('')
  })
})

describe('the summary of a rendered call', () => {
  it('tells apart the calls of one agent section, not the calls of another section', () => {
    const prompt = (end: string) => toolBlockText({ id: end, name: 'model_list', status: 'success', arguments: { filter: `The very long shared start of a filter ${end}` }, result: 'ok' })
    const state = createState(['ask', `${prompt('one')}\n\n${prompt('two')}`, 'more', prompt('three')], ['user', 'agent', 'user', 'agent'])

    expect(renderedToolCalls(state).map((call) => call.summary)).toEqual(['"…one"', '"…two"', '"The very long shared start of a filter…"'])
  })
})

describe('toolCallLabel', () => {
  it('names the call, its summary, and a state that the chip shows by a word or the spinner', () => {
    expect(toolCallLabel('model_list', '"gemini"', 'success')).toBe('Tool call model_list, "gemini"')
    expect(toolCallLabel('model_list', '"gemini"', 'running')).toBe('Tool call model_list, "gemini", running')
    expect(toolCallLabel('model_list', '"gemini"', 'error')).toBe('Tool call model_list, "gemini", failed')
    expect(toolCallLabel('model_list', '', 'interrupted')).toBe('Tool call model_list, interrupted')
    expect(toolCallLabel('model_invoke', '"studio/paint"', 'notRun')).toBe('Tool call model_invoke, "studio/paint", not run')
    expect(toolCallLabel('model_list', '', 'success')).toBe('Tool call model_list')
  })

  it('says that Dez does not have the tool, as the chip does', () => {
    expect(toolCallLabel('crop_scale_image', '', 'success')).toBe('Tool call, old/unrecognized tool: crop_scale_image')
    expect(toolCallLabel('web_search', '', 'error')).toBe('Tool call, old/unrecognized tool: web_search, failed')
  })

  // A call that waits for its turn has a running block; the name follows
  // the chip's lead instead (the still spinner).
  it('tells that a running call waits in its group, and leaves the phase out of an ended block', () => {
    expect(toolCallLabel('model_list', '"gemini"', 'running', 'intermediate', undefined, 'waiting')).toBe('Tool call model_list, "gemini", waiting, intermediate')
    expect(toolCallLabel('model_list', '"gemini"', 'error', '', undefined, 'waiting')).toBe('Tool call model_list, "gemini", failed')
  })

  it('ends with the label of an intermediate call', () => {
    expect(toolCallLabel('model_invoke', '"studio/paint"', 'success', 'intermediate asset hidden')).toBe('Tool call model_invoke, "studio/paint", intermediate asset hidden')
    expect(toolCallLabel('model_invoke', '"studio/paint"', 'running', 'intermediate')).toBe('Tool call model_invoke, "studio/paint", running, intermediate')
  })

  // A live time would change the name each second: only the time that a
  // call took is in it.
  it('tells the time that the call took, before the label of an intermediate call', () => {
    expect(toolCallLabel('model_list', '"gemini"', 'success', '', 4213)).toBe('Tool call model_list, "gemini", took 4.2 seconds')
    expect(toolCallLabel('model_list', '', 'error', '', 61_000)).toBe('Tool call model_list, failed, took 1 minute 1 second')
    expect(toolCallLabel('model_invoke', '"studio/paint"', 'success', 'intermediate asset hidden', 2500)).toBe('Tool call model_invoke, "studio/paint", took 2.5 seconds, intermediate asset hidden')
  })

  // The job of the call is what takes long: its time takes the place of
  // the time of the call. A live time is left out.
  it('tells the status of the job that the call started, and the time that the job ran in place of the time of the call', () => {
    const label = (durationMs: number | undefined, job: ChipJob | null, note = '') => toolCallLabel('model_invoke', '"studio/paint"', 'success', note, durationMs, null, job)

    expect(label(1000, { status: 'running', time: { ms: 5000, live: true } })).toBe('Tool call model_invoke, "studio/paint", job running')
    expect(label(1200, { status: 'finished', time: { ms: 64_000, live: false } })).toBe('Tool call model_invoke, "studio/paint", job took 1 minute 4 seconds')
    expect(label(1200, { status: 'failed', time: { ms: 2500, live: false } })).toBe('Tool call model_invoke, "studio/paint", job failed after 2.5 seconds')
    expect(label(1200, { status: 'timed out', time: null })).toBe('Tool call model_invoke, "studio/paint", took 1.2 seconds, job timed out')
    expect(label(undefined, { status: 'finished', time: null })).toBe('Tool call model_invoke, "studio/paint"')
    expect(label(1200, { status: null, time: null })).toBe('Tool call model_invoke, "studio/paint", took 1.2 seconds')
    expect(label(undefined, { status: 'finished', time: { ms: 4200, live: false } }, 'intermediate asset hidden')).toBe('Tool call model_invoke, "studio/paint", job took 4.2 seconds, intermediate asset hidden')
  })
})

describe('the label and the type symbols of an intermediate chip', () => {
  const image = { kind: 'image', path: HIDDEN_IMAGE_PATH, id: 'b', linked: false, model: null, earlierJob: null } as const
  const clip = (kind: 'audio' | 'video') => ({ kind: 'clip', tag: { kind, id: 'c', type: `${kind}/x`, src: null, url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }, linkedSrc: false, model: null }) as const

  function call(more: Partial<IntermediateCall>): IntermediateCall {
    return { jobIds: ['j-aaaa'], assets: [], text: '', status: null, ...more }
  }

  it('says what the chip hides, and that it is hidden only while the panel is closed', () => {
    expect(intermediateLabel(call({ assets: [image] }), false)).toBe('intermediate asset hidden')
    expect(intermediateLabel(call({ assets: [image] }), true)).toBe('intermediate asset')
    expect(intermediateLabel(call({ assets: [image, clip('audio')] }), false)).toBe('intermediate assets hidden')
    expect(intermediateLabel(call({ assets: [image, clip('audio')] }), true)).toBe('intermediate assets')
    expect(intermediateLabel(call({ text: 'The cat is blue.', status: 'finished' }), false)).toBe('intermediate text hidden')
    expect(intermediateLabel(call({ text: 'The cat is blue.', status: 'finished' }), true)).toBe('intermediate text')
  })

  it('says only "intermediate" for a call that hides nothing', () => {
    for (const nothing of [call({}), call({ jobIds: [] }), call({ status: 'failed' }), call({ status: 'timed out' }), call({ status: 'finished' })]) {
      expect(intermediateLabel(nothing, false)).toBe('intermediate')
      expect(intermediateLabel(nothing, true)).toBe('intermediate')
    }
  })

  it('shows each type of the hidden assets once, in the order of the output types', () => {
    expect(intermediateSymbols(call({ assets: [image] }), null)).toStrictEqual(['image'])
    expect(intermediateSymbols(call({ assets: [clip('video'), clip('audio'), image, image] }), ['text'])).toStrictEqual(['image', 'audio', 'video'])
    expect(intermediateSymbols(call({ text: 'The cat is blue.', status: 'finished' }), ['image'])).toStrictEqual(['text'])
  })

  it('shows what the model makes while the job has no result: its one type that is not text, else text', () => {
    expect(intermediateSymbols(call({}), ['image'])).toStrictEqual(['image'])
    expect(intermediateSymbols(call({ jobIds: [] }), ['text', 'video'])).toStrictEqual(['video'])
    expect(intermediateSymbols(call({}), ['text'])).toStrictEqual(['text'])
    // The type is not known: two types, no outputs, a model that Dez does
    // not have.
    expect(intermediateSymbols(call({}), ['image', 'audio'])).toStrictEqual([])
    expect(intermediateSymbols(call({}), [])).toStrictEqual([])
    expect(intermediateSymbols(call({}), null)).toStrictEqual([])
  })

  it('shows no type for a job that ended with nothing to hide', () => {
    for (const status of ['failed', 'timed out', 'finished'] as const) {
      expect(intermediateSymbols(call({ status }), ['image'])).toStrictEqual([])
    }
  })
})
