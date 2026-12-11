import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { goneJobsQuestion } from '../../src/controller/goneJobs'
import { JOBS_PANEL_SIZE_DEFAULT, JOBS_PANEL_SIZE_MIN } from '../../src/model/jobsPanelSize'
import { jobCallLabel, jobCancelText, NO_ENDED_JOBS, type JobInfo, type JobRow as StoreJobRow, type JobRows, type JobStatus } from '../../src/model/tools/jobs'
import { jobInfo } from '../../src/model/tools/testing'
import { CANCEL_ALL_JOBS_QUESTION } from '../../src/view/thread/jobsLabel'
import { boxRect, dragHandle, elementAtIs } from './harness/boxResize'
import { consoleErrors, elementCenter, exists, movePointer, pointerClick, pointerClickAt, promptButtons, promptMessage, resetConsoleErrors, screenshotOnFailure, typeKeys, waitFor, waitForValue, withSmallerWindow } from './harness/dom'
import { appFilePath, filesIn, readAppState, readModelCache, workDir, writeTestFile } from './harness/fixtures'
import { solidPng } from './harness/images'
import { startedJob, waitCall } from './harness/jobs'
import { evalCall, expectReplyEnd, expectRunsEnded } from './harness/jsEval'
import { startMockProviderApp, takeRequest, takeRequestTo, type MockProviderApp } from './harness/mockProviderApp'
import { answerHeld, mockChatPath, mockModelKey, openAiToolCall, sendChatReply, sendToolCalls, toolResult, type HeldRequest, type MockProvider } from './harness/mockServer'
import { processExists, runningProgram } from './harness/processes'
import type { E2EBrowser } from './harness/session'
import { activeConversationId, activeTabId, editorDoc, endedReply, focusedArea, focusEditor, newTab, sbpCall, setCaret, submit } from './harness/thread'
import { panelJobResults, pressToolChip, toolChips } from './harness/toolChips'

// The jobs of a tab, driven through the real app against a mock chat model
// and a mock of Venice's media API (`mediaApi: { format: 'venice' }`) in
// this process. Most jobs are `js_eval` calls whose code runs in the real
// Deno of the debug build for longer than the wait of its call, so each
// one runs on as a job.
//
// - A Stop of the reply (the Stop button, or Escape) hands its jobs on to
//   the next reply of the tab. While the active tab has jobs, the jobs tag
//   of the bottom bar shows how many jobs of the batch are done, failed,
//   cancelled, and running, the failed ones in red and the cancelled ones
//   in gray, with a wheel that fills with a part of each color as they
//   end. Its popup lists them, each open one with a cancel: the jobs that
//   ended first, then the cancelled ones, and the jobs that run last; each
//   group in the order of the starts. The tag and the open popup follow
//   each `job_cancel` of the model of that next reply.
//   One cancel of the user asks nothing; Cancel All asks first. A panel
//   over the popup gets Escape first.
// - A job whose result a reply got stays in the popup, quiet and with no
//   cancel, until the reply ends; then the tag goes. So does a job that a
//   cancel ended, as cancelled.
// - The assets of a job are `@id` chips in its row. The image of a job of
//   the code of a `js_eval` run has a chip with no id until the result of
//   the run goes into the reply. A rest of the pointer on a chip shows the
//   asset next to the popup; a press in the box keeps it, and a press
//   outside, Escape, and the close of the popup close it.
// - The details button of a row shows the details of its job in a dialog
//   over the popup, which Escape closes alone: the prompt and the
//   parameters of a `model_invoke` request, or the whole code of a
//   `js_eval` call in a read-only text field.
// - A drag of the top, the left, or the top left handle of the popup
//   resizes it. The size stays for the next popup, in app_state.json.
// - An edit of the user that takes out the start of an open job (the block
//   of its call) asks whether to cancel the job, with the focus on Keep:
//   the next key of a user who still types keeps the job. A job that the
//   user keeps is not asked about again: an undo and a redo of the edit
//   ask nothing.
// - The result of a job comes into the open panel of the chip of its call
//   when a `jobs_wait` call of the reply gets it.
//
// One app session serves the whole file. Each test has its own tab.

const CALLER: MockProvider = { id: 'caller', name: 'Caller Mock', modelId: 'caller-model', modelName: 'Caller Model' }
const CHAT_PATH = mockChatPath(CALLER)

// An image model of a model list, as only a list entry gives a model its
// parameters: here `aspect_ratio`.
const STUDIO: MockProvider = { id: 'studio', name: 'Studio Mock', modelId: 'paint-model', modelName: 'Paint Model' }
const STUDIO_LIST = {
  object: 'list',
  data: [{ id: STUDIO.modelId, name: STUDIO.modelName, type: 'image', model_spec: { constraints: { aspectRatios: ['1:1', '16:9'], defaultAspectRatio: '1:1' } } }],
}
const GENERATE_PATH = `/${STUDIO.id}/v1/image/generate`
const PAINT_PROMPT = 'A fox in the snow'

// Code that runs until the test ends it, with a time limit past the test.
const LONG_CODE = 'await new Promise((resolve) => setTimeout(resolve, 280_000))'
const LONG_LIMIT = { timeout_seconds: 300 }
// Code that ends after the wait of its call: it gives a text, or throws.
const DONE_CODE = 'await new Promise((resolve) => setTimeout(resolve, 2500))\nreturn "done"'
const FAIL_CODE = 'await new Promise((resolve) => setTimeout(resolve, 2000))\nthrow new Error("broken")'
// Code that starts a `video ffmpeg` job that draws a red square, takes its
// result, and runs on until the test writes `go` into the work folder of
// the conversation.
const DRAW_CODE = [
  // More than the 1 second that the call waits for the run, so that the
  // run is job 1, and the job of its code job 2.
  'await new Promise((resolve) => setTimeout(resolve, 1500))',
  'await dez.sbp("dez.tools/video/ffmpeg", { arguments: "-f lavfi -i color=c=red:size=16x16:duration=1 -frames:v 1 -update 1 red.png" })',
  'await dez.sbp("dez.tools/jobs_wait")',
  'const go = async () => { try { await Deno.stat(`${dez.workFolder}/go`); return true } catch { return false } }',
  'while (!(await go())) await new Promise((resolve) => setTimeout(resolve, 100))',
  'return "drawn"',
].join('\n')

const READ_STATUS = 'a reply got its result'

// How long a test waits to see that no question comes: the check runs as
// soon as the store holds the edit.
const NO_QUESTION_MS = 1000

interface JobRow {
  id: string
  state: string
  title: string
  tool: string
  label: string
  status: string
}

// The parts of a row of the jobs popup that `JobRow` does not hold.
interface RowMarks {
  /** A reply got the result: the row is quiet. */
  read: boolean
  cancel: boolean
  /** The id of each asset (null for one that the reply does not hold
   *  yet), and the text of its chip. */
  chips: Array<{ id: string | null, text: string }>
}

describe('open jobs', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let workRoot: string

  const chatRequest = (): Promise<HeldRequest> => takeRequest(setup, CHAT_PATH)

  // The text and the tooltip of the jobs tag; null while it does not show.
  const tagText = (): Promise<string | null> => browser.execute(() => document.querySelector('.jobs-tag')?.textContent?.trim() ?? null)
  const tagTooltip = (): Promise<string | null> => browser.execute(() => document.querySelector('.jobs-tag')?.getAttribute('title') ?? null)

  // The progress wheel of the jobs tag: whether it is a ring with a hole
  // (a job runs), and the outcome and the share of each of its parts, to
  // two decimals; null while the tag does not show. The dash of a part
  // comes from its style: the value that its transition goes to.
  const tagWheel = (): Promise<{ hole: boolean, parts: Array<[string, number]> } | null> => browser.execute(() => {
    const wheel = document.querySelector('.jobs-tag__wheel')
    if (!wheel) return null
    return {
      hole: wheel.querySelector('.jobs-tag__track') !== null,
      parts: Array.from(wheel.querySelectorAll<SVGCircleElement>('.jobs-tag__segment'), (part): [string, number] => {
        const [dash, length] = part.style.strokeDasharray.split(/[\s,]+/).map((value) => parseFloat(value))
        return [part.dataset.outcome ?? '', Math.round(dash / length * 100) / 100]
      }),
    }
  })

  // The colors of the jobs tag, by the name of the theme color that each
  // one is (`other` for none): of each part of its text, and of each part
  // of its wheel. `gray` is the gray of the cancelled jobs.
  const tagColors = (): Promise<{ text: Array<[string, string]>, wheel: Array<[string, string]> }> => browser.execute(() => {
    const tag = document.querySelector<HTMLElement>('.jobs-tag')!
    const probe = tag.appendChild(document.createElement('span'))
    const names = Object.entries({
      text: 'var(--color-text)',
      error: 'var(--color-error)',
      brand: 'var(--color-brand)',
      muted: 'var(--color-muted)',
      gray: 'color-mix(in srgb, var(--color-text) 60%, var(--color-bg))',
    }).map(([name, color]) => {
      probe.style.color = color
      return [getComputedStyle(probe).color, name]
    })
    probe.remove()
    const nameOf = (color: string) => names.find(([value]) => value === color)?.[1] ?? 'other'
    return {
      text: Array.from(tag.querySelectorAll<HTMLElement>('[class^="jobs-tag__count--"]'), (part): [string, string] => [part.className.replace('jobs-tag__count--', ''), nameOf(getComputedStyle(part).color)]),
      wheel: Array.from(tag.querySelectorAll<SVGElement>('.jobs-tag__segment'), (part): [string, string] => [part.dataset.outcome ?? '', nameOf(getComputedStyle(part).stroke)]),
    }
  })

  // The rows of the jobs popup, in order; null while it is closed.
  const jobRows = (): Promise<JobRow[] | null> => browser.execute(() => {
    const popup = document.querySelector('.jobs-popup')
    return popup && Array.from(popup.querySelectorAll<HTMLElement>('.jobs-popup__job'), (row) => ({
      id: row.dataset.jobId ?? '',
      state: row.dataset.state ?? '',
      title: row.querySelector('.jobs-popup__title')?.textContent ?? '',
      tool: row.querySelector('.jobs-popup__tool')?.textContent ?? '',
      label: row.querySelector('.jobs-popup__label')?.textContent ?? '',
      status: row.querySelector('.jobs-popup__status')?.textContent ?? '',
    }))
  })

  // The marks of the rows of the jobs popup, in order; null while it is
  // closed.
  const rowMarks = (): Promise<RowMarks[] | null> => browser.execute(() => {
    const popup = document.querySelector('.jobs-popup')
    return popup && Array.from(popup.querySelectorAll<HTMLElement>('.jobs-popup__job'), (row) => ({
      read: row.hasAttribute('data-read'),
      cancel: row.querySelector('.jobs-popup__cancel') !== null,
      chips: Array.from(row.querySelectorAll<HTMLElement>('.jobs-popup__asset'), (chip) => ({ id: chip.dataset.assetId ?? null, text: chip.textContent?.trim() ?? '' })),
    }))
  })

  // The preview box of a chip: whether it shows, whether its asset has no
  // id, and the size of its image once it loaded; null while there is no
  // box.
  const previewBox = (): Promise<{ shown: boolean, noId: boolean, image: string | null } | null> => browser.execute(() => {
    const box = document.querySelector<HTMLElement>('.dez-asset-preview')
    if (!box) return null
    const image = box.querySelector<HTMLImageElement>('.dez-image__img')
    return {
      shown: box.hasAttribute('data-shown'),
      noId: box.hasAttribute('data-no-id'),
      image: image?.complete && image.naturalWidth > 0 ? `${image.naturalWidth}x${image.naturalHeight}` : null,
    }
  })

  // The pointer comes onto the chip `chip` (a selector) from out of the
  // popup, as a pointer that the user moves there.
  async function pointAt (chip: string): Promise<void> {
    await movePointer(browser, { x: 5, y: 5 })
    await movePointer(browser, await elementCenter(browser, chip))
  }

  // The row of the job `jobIds[at]`, which the call with the code `code`
  // started.
  const row = (jobIds: readonly string[], at: number, code: string, state: string, status: string): JobRow => ({ id: jobIds[at], state, title: `Job ${at + 1}`, tool: 'js_eval', label: jobCallLabel(code), status })

  // Sends the calls `calls` in the first round of a reply to `message`, and
  // stops the reply once it sent the results: with the Stop button, or with
  // Escape in the editor (`escape`). Gives the id of the job of each call.
  async function stoppedReplyWithJobs (message: string, calls: Array<{ id: string, code: string, more?: Record<string, unknown> }>, { escape = false } = {}): Promise<string[]> {
    await submit(browser, message)
    const first = await chatRequest()
    sendToolCalls(first.reply, calls.map(({ id, code, more }) => evalCall(id, code, more)))
    const second = await chatRequest()
    const jobIds = calls.map(({ id }) => startedJob(second, id))
    if (escape) {
      await focusEditor(browser)
      await browser.keys([Key.Escape])
    } else {
      await pointerClick(browser, '.submit-button')
    }
    await endedReply(browser)
    return jobIds
  }

  // Takes out the doc text from `from` to `to` with Backspace, an edit of
  // the user.
  async function deleteRange (from: number, to: number): Promise<void> {
    await focusEditor(browser)
    await setCaret(browser, from, to)
    await browser.keys(Key.Backspace)
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(CALLER, {}, {
      moreProviders: [{
        provider: STUDIO,
        config: {
          mediaApi: { format: 'venice' },
          fetchModels: true,
          models: [],
          modelOutputs: { path: 'type', values: { image: { outputs: ['image'], request: 'image' } } },
        },
      }],
      heldPaths: [GENERATE_PATH],
      jsonAnswers: { [`/${STUDIO.id}/v1/models`]: STUDIO_LIST },
    })
    browser = setup.browser
    workRoot = workDir(setup.app.home)
  })

  beforeEach(async () => {
    await newTab(browser)
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await setup.mock.dropOpenReplies(browser)
    // A failed test can leave long jobs, which would run on into the next
    // tests.
    await sbpCall(browser, 'dez.stream/cancelJobs', await activeTabId(browser), 'all')
  })

  afterAll(async () => {
    await setup?.stop()
  })

  it('lists the open jobs of the tab in the popup of the jobs tag, cancels one at once, and all after a question', async () => {
    const jobIds = await stoppedReplyWithJobs('Run three.', [
      { id: 'call_long', code: LONG_CODE, more: LONG_LIMIT },
      { id: 'call_done', code: DONE_CODE },
      { id: 'call_fail', code: FAIL_CODE },
    ])
    // Two of the three jobs end soon after the start: one done, one failed.
    await waitForValue(browser, 'the jobs tag once two jobs ended', tagText, '1 done · 1 failed · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, parts: [['done', 0.33], ['failed', 0.33]] })
    expect(await tagColors()).toStrictEqual({
      text: [['done', 'text'], ['failed', 'error'], ['running', 'text']],
      wheel: [['done', 'brand'], ['failed', 'error']],
    })
    await pointerClick(browser, '.jobs-tag')
    const longRow = row(jobIds, 0, LONG_CODE, 'running', 'Running')
    const failedRow = row(jobIds, 2, FAIL_CODE, 'failed', 'Failed · waits for a reply')
    // The jobs that ended come first, and the job that runs last.
    await waitForValue(browser, 'the rows once two jobs ended', jobRows, [
      row(jobIds, 1, DONE_CODE, 'finished', 'Finished · waits for a reply'),
      failedRow,
      longRow,
    ])
    // The two jobs that ended deleted their run folders.
    const program = await runningProgram(browser, workRoot)

    // The cancelled job stays, as cancelled, with no cancel, between the
    // failed job and the job that runs.
    await pointerClick(browser, `.jobs-popup__job[data-job-id="${jobIds[1]}"] .jobs-popup__cancel`)
    const cancelledRow = row(jobIds, 1, DONE_CODE, 'cancelled', 'Cancelled')
    await waitForValue(browser, 'the rows after one cancel', jobRows, [failedRow, cancelledRow, longRow])
    expect((await rowMarks())?.[1]).toStrictEqual({ read: false, cancel: false, chips: [] })
    expect(await tagText()).toBe('1 failed · 1 cancelled · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, parts: [['failed', 0.33], ['cancelled', 0.33]] })
    expect(await tagColors()).toStrictEqual({
      text: [['failed', 'error'], ['cancelled', 'gray'], ['running', 'text']],
      wheel: [['failed', 'error'], ['cancelled', 'muted']],
    })
    expect(await promptMessage(browser)).toBeNull()

    // Settings, History, and Help, which a key opens over the popup, take
    // Escape first. The next Escape closes the popup, and gives the
    // keyboard in it to the editor.
    for (const [open, overlay] of [
      ['dez.model/settings/open', '.settings-overlay'],
      ['dez.model/settings/historyOpen', '.history-overlay'],
      ['dez.model/settings/helpOpen', '.help-overlay'],
    ]) {
      await sbpCall(browser, open)
      await waitFor(browser, overlay)
      await browser.keys([Key.Escape])
      await waitForValue(browser, `${overlay} after Escape`, () => exists(browser, overlay), false)
      expect(await jobRows()).toStrictEqual([failedRow, cancelledRow, longRow])
    }
    await browser.execute(() => document.querySelector<HTMLElement>('.jobs-popup__cancel-all')?.focus())
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the popup after Escape', jobRows, null)
    expect(await focusedArea(browser)).toBe('editor')
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the popup open again', jobRows, [failedRow, cancelledRow, longRow])

    // Keep Jobs leaves the jobs, and the popup open under the question.
    await pointerClick(browser, '.jobs-popup__cancel-all')
    await waitForValue(browser, 'the question of Cancel All', () => promptMessage(browser), CANCEL_ALL_JOBS_QUESTION)
    expect(await promptButtons(browser)).toStrictEqual(['Keep Jobs', 'Cancel Jobs'])
    await pointerClick(browser, '.confirm-btn--cancel')
    await waitForValue(browser, 'no question after Keep Jobs', () => promptMessage(browser), null)
    expect(await jobRows()).toStrictEqual([failedRow, cancelledRow, longRow])

    await pointerClick(browser, '.jobs-popup__cancel-all')
    await waitForValue(browser, 'the question of Cancel All again', () => promptMessage(browser), CANCEL_ALL_JOBS_QUESTION)
    await pointerClick(browser, '.confirm-btn--confirm')
    await waitForValue(browser, 'the jobs tag after Cancel Jobs', tagText, null)
    expect(await jobRows()).toBeNull()
    await waitForValue(browser, 'the program of the long job runs', async () => processExists(program), false)
    await waitForValue(browser, 'run folders', () => filesIn(workRoot), [])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // The case of the user: Escape stops a reply, and the model of the reply
  // to the next message cancels the jobs that it no longer needs. A named
  // job that ended keeps its result, and stays done; a cancelled job stays
  // in the popup, as cancelled.
  it('updates the jobs tag and its open popup at each job_cancel of the reply that took over the jobs of a reply stopped with Escape', async () => {
    const jobIds = await stoppedReplyWithJobs('Run three.', [
      { id: 'call_a', code: LONG_CODE, more: LONG_LIMIT },
      { id: 'call_b', code: LONG_CODE, more: LONG_LIMIT },
      { id: 'call_done', code: DONE_CODE },
    ], { escape: true })
    const [a, b, done] = jobIds
    // A job that a `job_cancel` result names (`jobCancelText` reads its id,
    // number, status, and whether a wait gave its result).
    const namedJob = (id: string, number: number, code: string, status: JobInfo['status']): JobInfo =>
      jobInfo({ id, tool: 'js_eval', status, call: { number, label: jobCallLabel(code) } })
    await waitForValue(browser, 'the jobs tag once one job ended', tagText, '1 done · 2 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, parts: [['done', 0.33]] })
    await waitForValue(browser, 'run folders of the jobs that run', async () => (await filesIn(workRoot)).length, 2)

    await submit(browser, 'Only keep the second one.')
    const third = await chatRequest()
    await pointerClick(browser, '.jobs-tag')
    const bRow = row(jobIds, 1, LONG_CODE, 'running', 'Running')
    const doneRow = row(jobIds, 2, DONE_CODE, 'finished', 'Finished · waits for a reply')
    await waitForValue(browser, 'the rows in the reply to the next message', jobRows, [doneRow, row(jobIds, 0, LONG_CODE, 'running', 'Running'), bRow])

    sendToolCalls(third.reply, [openAiToolCall('call_cancel_a', 'job_cancel', { jobs: `${a} ${done}` })])
    const fourth = await chatRequest()
    expect(toolResult(fourth, 'call_cancel_a')).toBe(jobCancelText([namedJob(a, 1, LONG_CODE, 'cancelled'), namedJob(done, 3, DONE_CODE, 'finished')], [a], 1))
    const aCancelled = row(jobIds, 0, LONG_CODE, 'cancelled', 'Cancelled')
    await waitForValue(browser, 'the rows after the first job_cancel', jobRows, [doneRow, aCancelled, bRow])
    expect(await tagText()).toBe('1 done · 1 cancelled · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, parts: [['done', 0.33], ['cancelled', 0.33]] })
    expect(await tagTooltip()).toBe('1 of 3 jobs done, 1 cancelled.\nOpen jobs of this tab: 1 running, 1 waiting for a reply.\nClick to see them, or to cancel them.')
    await waitForValue(browser, 'run folders after the first job_cancel', async () => (await filesIn(workRoot)).length, 1)

    sendToolCalls(fourth.reply, [openAiToolCall('call_cancel_b', 'job_cancel', { jobs: b })])
    const fifth = await chatRequest()
    expect(toolResult(fifth, 'call_cancel_b')).toBe(jobCancelText([namedJob(b, 2, LONG_CODE, 'cancelled')], [b], 0))
    await waitForValue(browser, 'the rows after the second job_cancel', jobRows, [doneRow, aCancelled, row(jobIds, 1, LONG_CODE, 'cancelled', 'Cancelled')])
    expect(await tagText()).toBe('1 done · 2 cancelled')
    expect(await tagWheel()).toStrictEqual({ hole: false, parts: [['done', 0.33], ['cancelled', 0.67]] })
    await waitForValue(browser, 'run folders after the second job_cancel', () => filesIn(workRoot), [])

    // A reply that ends on its own ends its jobs: the tag goes, and the
    // popup with it.
    await sendChatReply(fifth.reply, CALLER.modelName)
    await endedReply(browser, 3)
    expect(await tagText()).toBeNull()
    expect(await jobRows()).toBeNull()
    await expectRunsEnded(setup)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('asks whether to cancel an open job when an edit takes out the block of its call, once for a job that the user keeps', async () => {
    const tabId = await activeTabId(browser)
    await stoppedReplyWithJobs('Wait twice.', [
      { id: 'call_a', code: LONG_CODE, more: LONG_LIMIT },
      { id: 'call_b', code: LONG_CODE, more: LONG_LIMIT },
    ])
    await waitForValue(browser, 'the jobs tag', tagText, '2 running')
    const startOf = (callId: string, doc: string): number => doc.indexOf(`<dez:tool id="${callId}"`)

    // The edit takes out the lines of the first block.
    let doc = await editorDoc(browser)
    await deleteRange(startOf('call_a', doc), startOf('call_b', doc))
    const first = goneJobsQuestion([{ number: 1, tool: 'js_eval' }])
    await waitForValue(browser, 'the question of job 1', () => promptMessage(browser), first.message)
    expect(await promptButtons(browser)).toStrictEqual([first.cancelLabel, first.confirmLabel])
    // The prompt can open while the user types: the next key, a Space,
    // clicks Keep Job, the button with the focus.
    await waitForValue(browser, 'the focus on Keep Job', () => browser.execute(() => document.activeElement?.textContent?.trim() ?? null), first.cancelLabel)
    await typeKeys(browser, ' ')
    await waitForValue(browser, 'no question after Keep Job', () => promptMessage(browser), null)
    expect(await tagText()).toBe('2 running')

    await sbpCall(browser, 'dez.editor/runKeyBinding', 'undo', 'undo')
    await waitForValue(browser, 'the block after undo', async () => startOf('call_a', await editorDoc(browser)) >= 0, true)
    await sbpCall(browser, 'dez.editor/runKeyBinding', 'redo', 'redo')
    await waitForValue(browser, 'the block after redo', async () => startOf('call_a', await editorDoc(browser)) >= 0, false)
    await browser.pause(NO_QUESTION_MS)
    expect(await promptMessage(browser)).toBeNull()

    // The edit takes out the second block: Cancel Job ends its job.
    doc = await editorDoc(browser)
    const end = '</dez:tool>'
    const from = startOf('call_b', doc)
    await deleteRange(from, doc.indexOf(end, from) + end.length)
    const second = goneJobsQuestion([{ number: 2, tool: 'js_eval' }])
    await waitForValue(browser, 'the question of job 2', () => promptMessage(browser), second.message)
    await pointerClick(browser, '.confirm-btn--confirm')
    await waitForValue(browser, 'the jobs tag after Cancel Job', tagText, '1 cancelled · 1 running')
    await waitForValue(browser, 'run folders after Cancel Job', async () => (await filesIn(workRoot)).length, 1)

    // An edit that takes out no start asks nothing.
    await focusEditor(browser)
    await setCaret(browser, (await editorDoc(browser)).length)
    await typeKeys(browser, 'More.')
    await browser.pause(NO_QUESTION_MS)
    expect(await promptMessage(browser)).toBeNull()

    await sbpCall(browser, 'dez.stream/cancelJobs', tabId, 'all')
    await waitForValue(browser, 'the jobs tag at the end', tagText, null)
    await waitForValue(browser, 'run folders at the end', () => filesIn(workRoot), [])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('keeps each job of a reply in the popup until the reply ends: a job whose result a reply got stays, quiet and with no cancel, and the tag shows a pie while no job runs', async () => {
    await submit(browser, 'Run two.')
    const first = await chatRequest()
    sendToolCalls(first.reply, [evalCall('call_done', DONE_CODE), evalCall('call_fail', FAIL_CODE)])
    const second = await chatRequest()
    const jobIds = [startedJob(second, 'call_done'), startedJob(second, 'call_fail')]
    // With no job that runs, the wheel is a pie, with no hole.
    await waitForValue(browser, 'the jobs tag once both jobs ended', tagText, '1 done · 1 failed')
    expect(await tagWheel()).toStrictEqual({ hole: false, parts: [['done', 0.5], ['failed', 0.5]] })
    await pointerClick(browser, '.jobs-tag')
    const failedRow = row(jobIds, 1, FAIL_CODE, 'failed', 'Failed · waits for a reply')
    await waitForValue(browser, 'the rows of the ended jobs', jobRows, [row(jobIds, 0, DONE_CODE, 'finished', 'Finished · waits for a reply'), failedRow])

    // A wait for one job gets its result: its row stays, quiet, with no
    // cancel, and the job stays in the done count.
    sendToolCalls(second.reply, [openAiToolCall('call_wait', 'jobs_wait', { jobs: jobIds[0] })])
    const third = await chatRequest()
    const readRow = row(jobIds, 0, DONE_CODE, 'finished', `Finished · ${READ_STATUS}`)
    await waitForValue(browser, 'the rows after the wait', jobRows, [readRow, failedRow])
    expect(await rowMarks()).toStrictEqual([{ read: true, cancel: false, chips: [] }, { read: false, cancel: true, chips: [] }])
    expect(await tagText()).toBe('1 done · 1 failed')
    expect(await tagWheel()).toStrictEqual({ hole: false, parts: [['done', 0.5], ['failed', 0.5]] })
    expect(await tagTooltip()).toBe('1 of 2 jobs done, 1 failed.\nOpen jobs of this tab: 1 waiting for a reply.\nClick to see them, or to cancel them.')

    // The last result leaves no open job: the rows stay, with no Cancel
    // All, until the reply ends. Then the tag goes, and the popup with it.
    sendToolCalls(third.reply, [waitCall('call_wait_rest')])
    const fourth = await chatRequest()
    await waitForValue(browser, 'the rows after the last wait', jobRows, [readRow, row(jobIds, 1, FAIL_CODE, 'failed', `Failed · ${READ_STATUS}`)])
    expect((await rowMarks())?.map(({ cancel }) => cancel)).toStrictEqual([false, false])
    expect(await exists(browser, '.jobs-popup__cancel-all')).toBe(false)
    expect(await tagText()).toBe('1 done · 1 failed')
    expect(await tagTooltip()).toBe('1 of 2 jobs done, 1 failed.\nNo job is open: a reply got each result.\nClick to see the jobs.')
    await expectReplyEnd(setup, CALLER, fourth)
    await waitForValue(browser, 'the jobs tag after the reply end', tagText, null)
    expect(await jobRows()).toBeNull()
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the result of a job in the open panel of its call when the reply gets it', async () => {
    await submit(browser, 'Wait a bit.')
    const first = await chatRequest()
    sendToolCalls(first.reply, [evalCall('call_slow', 'await new Promise((resolve) => setTimeout(resolve, 2000))\nreturn "slow done"')])
    const second = await chatRequest()
    const jobId = startedJob(second, 'call_slow')
    await pressToolChip(browser, 0)
    await waitForValue(browser, 'the open panel', async () => (await toolChips(browser)).map(({ open }) => open), [true])
    expect(await panelJobResults(browser, 0)).toBeNull()

    sendToolCalls(second.reply, [waitCall('call_wait')])
    const third = await chatRequest()
    await waitForValue(browser, 'the job in the panel', async () => {
      const part = await panelJobResults(browser, 0)
      return part && { heading: part.heading, jobs: part.jobs.map(({ status, id, state, failed, assets }) => ({ status, id, state, failed, assets })) }
    }, { heading: 'Job result', jobs: [{ status: 'finished', id: jobId, state: 'finished', failed: false, assets: [] }] })
    const [job] = (await panelJobResults(browser, 0))?.jobs ?? []
    expect(job.result).toContain('slow done')
    expect(job.time?.title).toMatch(/^Ran for /)
    // The panel stayed open, and the chip of the wait is closed.
    expect((await toolChips(browser)).map(({ open }) => open)).toStrictEqual([true, false])

    await expectReplyEnd(setup, CALLER, third)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the assets of a job as chips that show the asset on a rest of the pointer: the image of a job of the code of a js_eval run has a chip with no id until the result of the run goes into the reply', async () => {
    const go = appFilePath(setup.app.home, 'work', await activeConversationId(browser), 'go')
    await submit(browser, 'Draw a red square.')
    const first = await chatRequest()
    sendToolCalls(first.reply, [evalCall('call_draw', DRAW_CODE)])
    const second = await chatRequest()
    const runId = startedJob(second, 'call_draw')
    await pointerClick(browser, '.jobs-tag')
    const summary = async () => (await jobRows())?.map(({ title, tool, state, status }) => ({ title, tool, state, status })) ?? null
    // The code took the result of its job: a reply has it, but not the
    // image, which the run keeps by a handle. The job that ended comes
    // before the run, which runs on.
    await waitForValue(browser, 'the rows once the job of the code ended', summary, [
      { title: 'Job 2', tool: 'video', state: 'finished', status: `Finished · ${READ_STATUS}` },
      { title: 'Job 1', tool: 'js_eval', state: 'running', status: 'Running' },
    ])
    expect(await rowMarks()).toStrictEqual([
      { read: true, cancel: false, chips: [{ id: null, text: 'image' }] },
      { read: false, cancel: true, chips: [] },
    ])
    const innerId = (await jobRows())?.[0].id
    const chip = `.jobs-popup__job[data-job-id="${innerId}"] .jobs-popup__asset`

    await pointAt(chip)
    await waitForValue(browser, 'the box of the chip with no id', previewBox, { shown: true, noId: true, image: '16x16' })
    // A press in the box is for the asset: the box and the popup stay.
    const box = await boxRect(browser, '.dez-asset-preview')
    await pointerClickAt(browser, { x: box.left + 3, y: box.top + box.height / 2 })
    expect(await previewBox()).toMatchObject({ shown: true })
    expect(await exists(browser, '.jobs-popup')).toBe(true)
    // A press outside closes both.
    const scroller = await boxRect(browser, '.cm-scroller')
    const outside = { x: scroller.left + 20, y: scroller.top + 40 }
    expect(await elementAtIs(browser, outside, '.dez-asset-preview, .jobs-popup')).toBe(false)
    await pointerClickAt(browser, outside)
    await waitForValue(browser, 'the box and the popup after a press outside', async () => ({ box: await previewBox(), popup: await exists(browser, '.jobs-popup') }), { box: null, popup: false })

    // One Escape closes both, and does not stop the reply.
    await pointerClick(browser, '.jobs-tag')
    await pointAt(chip)
    await waitForValue(browser, 'the box again', async () => (await previewBox())?.shown ?? false, true)
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the box and the popup after Escape', async () => ({ box: await previewBox(), popup: await exists(browser, '.jobs-popup') }), { box: null, popup: false })

    // The result of the run goes into the reply: both chips get the id of
    // the image, whose box shows the asset of the reply.
    sendToolCalls(second.reply, [openAiToolCall('call_wait_run', 'jobs_wait', { jobs: runId })])
    await writeTestFile(go, Buffer.from(''))
    const third = await chatRequest()
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the rows once the reply has the image', rowMarks, [
      { read: true, cancel: false, chips: [{ id: 'a', text: '@a' }] },
      { read: true, cancel: false, chips: [{ id: 'a', text: '@a' }] },
    ])
    await pointAt(chip)
    await waitForValue(browser, 'the box of the chip with an id', previewBox, { shown: true, noId: false, image: '16x16' })

    // The end of the reply closes the popup, and the box with it.
    await sendChatReply(third.reply, CALLER.modelName)
    await endedReply(browser)
    await waitForValue(browser, 'the box and the tag after the reply end', async () => ({ box: await previewBox(), tag: await tagText() }), { box: null, tag: null })
    await expectRunsEnded(setup)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the prompt and the parameters of a model_invoke job in a dialog over the popup, which Escape closes alone', async () => {
    // The list comes with the model check of the app start.
    await waitForValue(browser, 'the model list of the studio', async () => (await readModelCache(setup.app.home))?.providers[STUDIO.id]?.models.map(({ id }) => id) ?? [], [STUDIO.modelId])
    await submit(browser, 'Paint a fox.')
    const first = await takeRequestTo(setup, CHAT_PATH)
    sendToolCalls(first.reply, [openAiToolCall('call_paint', 'model_invoke', { model: mockModelKey(STUDIO), prompt: PAINT_PROMPT, parameters: JSON.stringify({ aspect_ratio: '16:9' }) })])
    const paint = await takeRequestTo(setup, GENERATE_PATH)
    expect(JSON.parse(paint.body)).toMatchObject({ model: STUDIO.modelId, prompt: PAINT_PROMPT, aspect_ratio: '16:9' })
    const second = await takeRequestTo(setup, CHAT_PATH)
    const jobId = startedJob(second, 'call_paint')
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the row of the job', async () => (await jobRows())?.map(({ id, tool, state }) => ({ id, tool, state })) ?? null, [{ id: jobId, tool: 'model_invoke', state: 'running' }])

    await pointerClick(browser, `.jobs-popup__job[data-job-id="${jobId}"] .jobs-popup__details`)
    const dialog = () => browser.execute(() => {
      const box = document.querySelector('.job-request-dialog')
      return box && {
        title: box.querySelector('.job-request-title')?.textContent ?? '',
        model: box.querySelector('.job-request-model span:last-child')?.textContent ?? '',
        prompt: box.querySelector('.job-request-prompt')?.textContent ?? null,
        parameters: Array.from(box.querySelectorAll('.job-request-parameters dt'), (name) => [name.textContent ?? '', name.nextElementSibling?.textContent ?? '']),
        focus: document.activeElement?.textContent?.trim() ?? null,
      }
    })
    await waitForValue(browser, 'the dialog of the request', dialog, {
      title: 'Job 1 · model_invoke',
      model: STUDIO.modelName,
      prompt: PAINT_PROMPT,
      parameters: [['aspect_ratio', '16:9']],
      focus: 'Close',
    })
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the dialog after Escape', dialog, null)
    expect(await exists(browser, '.jobs-popup')).toBe(true)

    // The job ends, and a wait puts its image into the reply: the row keeps
    // its details button, and gets the chip of the image.
    answerHeld(paint.reply, 'application/json', JSON.stringify({ images: [solidPng(48, 36, [200, 120, 20]).toString('base64')] }))
    sendToolCalls(second.reply, [waitCall('call_wait')])
    const third = await takeRequestTo(setup, CHAT_PATH)
    await waitForValue(browser, 'the row after the wait', rowMarks, [{ read: true, cancel: false, chips: [{ id: 'a', text: '@a' }] }])
    expect(await exists(browser, `.jobs-popup__job[data-job-id="${jobId}"] .jobs-popup__details`)).toBe(true)

    await sendChatReply(third.reply, CALLER.modelName)
    await endedReply(browser)
    await waitForValue(browser, 'the jobs tag after the reply end', tagText, null)
    await expectRunsEnded(setup)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  it('shows the whole code of a js_eval job that runs in a read-only text field of a dialog over the popup, which Escape closes alone', async () => {
    const tabId = await activeTabId(browser)
    const [jobId] = await stoppedReplyWithJobs('Run a long one.', [{ id: 'call_long', code: LONG_CODE, more: LONG_LIMIT }])
    await waitForValue(browser, 'the jobs tag', tagText, '1 running')
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the row of the job', jobRows, [row([jobId], 0, LONG_CODE, 'running', 'Running')])

    await pointerClick(browser, `.jobs-popup__job[data-job-id="${jobId}"] .jobs-popup__details`)
    const dialog = () => browser.execute(() => {
      const box = document.querySelector('.job-request-dialog')
      const field = box?.querySelector<HTMLTextAreaElement>('.job-request-command')
      return box && {
        title: box.querySelector('.job-request-title')?.textContent ?? '',
        heading: box.querySelector('.job-request-label')?.textContent ?? '',
        value: field?.value ?? null,
        readOnly: field?.readOnly ?? null,
        disabled: field?.disabled ?? null,
        focus: document.activeElement?.textContent?.trim() ?? null,
      }
    })
    await waitForValue(browser, 'the dialog of the code', dialog, {
      title: 'Job 1 · js_eval',
      heading: 'Code',
      value: LONG_CODE,
      readOnly: true,
      disabled: false,
      focus: 'Close',
    })

    // A key in the field changes no text.
    await browser.execute(() => document.querySelector<HTMLTextAreaElement>('.job-request-command')?.focus())
    await typeKeys(browser, 'x')
    expect(await dialog()).toMatchObject({ value: LONG_CODE })

    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the dialog after Escape', dialog, null)
    expect(await exists(browser, '.jobs-popup')).toBe(true)

    await sbpCall(browser, 'dez.stream/cancelJobs', tabId, 'all')
    await waitForValue(browser, 'the jobs tag at the end', tagText, null)
    await waitForValue(browser, 'run folders at the end', () => filesIn(workRoot), [])
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // At the least width of the window (600 px, tauri.conf.json), the words
  // of four parts do not fit next to the model picker: the tag shows the
  // counts alone, each after a dot, and the end of the bar stays in the
  // window. The rows go straight into the store, as only their counts
  // matter here.
  it('shows only the counts of the jobs tag, with a dot each, when the bottom bar is too narrow for its words, so that Submit stays in view', async () => {
    const conversationId = await activeConversationId(browser)
    const storeRow = (number: number, status: JobStatus): StoreJobRow => ({ id: `j-000${number}`, number, tool: 'js_eval', label: 'await work()', startedAt: 0, endedAt: status === 'running' ? null : 1000, status, read: status !== 'running', assets: [] })
    await sbpCall(browser, 'dez.model/jobRows/set', conversationId, {
      rows: [storeRow(1, 'finished'), storeRow(2, 'failed'), storeRow(3, 'cancelled'), storeRow(4, 'running')],
      earlier: { done: 120, failed: 10, cancelled: 3 },
    } satisfies JobRows)
    const full = '121 done · 11 failed · 4 cancelled · 1 running'
    await waitForValue(browser, 'the full form of the tag', tagText, full)
    const tagForm = () => browser.execute(() => {
      const tag = document.querySelector<HTMLElement>('.jobs-tag')!
      const bar = document.querySelector<HTMLElement>('.bottom-bar')!
      return {
        counts: Array.from(tag.querySelectorAll('[class^="jobs-tag__count--"]'), (part) => [part.className.replace('jobs-tag__count--', ''), part.textContent, part.querySelector('.jobs-tag__dot') !== null]),
        label: tag.getAttribute('aria-label'),
        inView: bar.scrollWidth <= bar.clientWidth && document.querySelector('.submit-button')!.getBoundingClientRect().right <= window.innerWidth,
      }
    })
    await withSmallerWindow(browser, ({ height }) => ({ width: 600, height }), async () => {
      await waitForValue(browser, 'the short form of the tag', tagForm, {
        counts: [['done', '121', true], ['failed', '11', true], ['cancelled', '4', true], ['running', '1', true]],
        label: full,
        inView: true,
      })
    })
    await waitForValue(browser, 'the words again in the wide window', tagText, full)
    expect(await tagForm()).toMatchObject({ label: null, inView: true })
    await sbpCall(browser, 'dez.model/jobRows/set', conversationId, { rows: [], earlier: NO_ENDED_JOBS } satisfies JobRows)
    expect(await consoleErrors(browser)).toStrictEqual([])
  })

  // Last: the size stays for the tests after it.
  it('resizes the popup by its top, left, and top left handles, and keeps the size for the next popup and in app_state.json', async () => {
    // Five ended jobs: rows that are taller than the smallest popup and a
    // drag. The calls of a round run one after another, each with its wait.
    const calls = Array.from({ length: 5 }, (_, n) => ({ id: `call_done_${n}`, code: DONE_CODE }))
    await stoppedReplyWithJobs('Run five.', calls)
    await waitForValue(browser, 'the jobs tag once the jobs ended', tagText, '5 done')
    await pointerClick(browser, '.jobs-tag')
    await waitFor(browser, '.jobs-popup')
    const popup = () => boxRect(browser, '.jobs-popup')
    // The size of the inline style of the popup.
    const size = () => browser.execute(() => {
      const { style } = document.querySelector<HTMLElement>('.jobs-popup')!
      return { width: parseFloat(style.width), maxHeight: parseFloat(style.maxHeight) }
    })
    const start = await popup()
    expect(await size()).toStrictEqual(JOBS_PANEL_SIZE_DEFAULT)
    expect(start.width).toBe(JOBS_PANEL_SIZE_DEFAULT.width)
    expect(start.height).toBeGreaterThanOrEqual(JOBS_PANEL_SIZE_MIN.maxHeight + 80)

    // The right edge and the bottom stay where they are: the popup grows up
    // and to the left.
    await dragHandle(browser, '.jobs-popup', 'top', { dx: 0, dy: 80 })
    const shorter = await popup()
    expect(await size()).toStrictEqual({ width: start.width, maxHeight: Math.round(start.height - 80) })
    expect(shorter.height).toBeCloseTo(start.height - 80, 0)
    expect([shorter.right, shorter.bottom, shorter.width]).toStrictEqual([start.right, start.bottom, start.width])

    // The release is out of the popup, which stays open.
    await dragHandle(browser, '.jobs-popup', 'left', { dx: -80, dy: 0 })
    const wider = await popup()
    expect(await size()).toStrictEqual({ width: shorter.width + 80, maxHeight: shorter.height })
    expect([wider.right, wider.top, wider.bottom]).toStrictEqual([shorter.right, shorter.top, shorter.bottom])

    await dragHandle(browser, '.jobs-popup', 'corner-left', { dx: 40, dy: -40 })
    const resized = await popup()
    const kept = { width: wider.width - 40, maxHeight: wider.height + 40 }
    expect(await size()).toStrictEqual(kept)
    expect([resized.width, resized.height]).toStrictEqual([kept.width, kept.maxHeight])
    expect([resized.right, resized.bottom]).toStrictEqual([wider.right, wider.bottom])

    await waitForValue(browser, 'the saved size', async () => (await readAppState(setup.app.home))?.jobsPanelSize, kept)
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the popup closed', jobRows, null)
    await pointerClick(browser, '.jobs-tag')
    await waitFor(browser, '.jobs-popup')
    expect(await size()).toStrictEqual(kept)
    expect(await popup()).toMatchObject({ width: kept.width, height: kept.maxHeight })
    expect(await consoleErrors(browser)).toStrictEqual([])
  })
})
