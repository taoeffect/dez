import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Key } from 'webdriverio'
import { goneJobsQuestion } from '../../src/controller/goneJobs'
import { jobCallLabel, jobCancelText, type JobInfo } from '../../src/model/tools/jobs'
import { jobInfo } from '../../src/model/tools/testing'
import { CANCEL_ALL_JOBS_QUESTION } from '../../src/view/thread/jobsLabel'
import { consoleErrors, pointerClick, promptButtons, promptMessage, resetConsoleErrors, screenshotOnFailure, typeKeys, waitFor, waitForValue } from './harness/dom'
import { filesIn, workDir } from './harness/fixtures'
import { startedJob, waitCall } from './harness/jobs'
import { evalCall, expectReplyEnd, expectRunsEnded } from './harness/jsEval'
import { startMockProviderApp, takeRequest, type MockProviderApp } from './harness/mockProviderApp'
import { mockChatPath, openAiToolCall, sendChatReply, sendToolCalls, toolResult, type HeldRequest, type MockProvider } from './harness/mockServer'
import { processExists, runningProgram } from './harness/processes'
import type { E2EBrowser } from './harness/session'
import { activeTabId, editorDoc, endedReply, focusedArea, focusEditor, newTab, sbpCall, setCaret, submit } from './harness/thread'
import { panelJobResults, pressToolChip, toolChips } from './harness/toolChips'

// The open jobs of a tab, driven through the real app against a mock chat
// model in this process. The jobs are `js_eval` calls whose code runs in
// the real Deno of the debug build for longer than the wait of its call,
// so each one runs on as a job.
//
// - A Stop of the reply (the Stop button, or Escape) hands its jobs on to
//   the next reply of the tab. While the active tab has open jobs, the
//   jobs tag of the bottom bar shows how many jobs of the batch are done
//   and how many run, with a wheel that fills as they end, and its popup
//   lists the open ones, each with a cancel. The tag and the open popup
//   follow each `job_cancel` of the model of that next reply. One cancel
//   of the user asks nothing; Cancel All asks first. A panel over the
//   popup gets Escape first.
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

// Code that runs until the test ends it, with a time limit past the test.
const LONG_CODE = 'await new Promise((resolve) => setTimeout(resolve, 280_000))'
const LONG_LIMIT = { timeout_seconds: 300 }
// Code that ends after the wait of its call: it gives a text, or throws.
const DONE_CODE = 'await new Promise((resolve) => setTimeout(resolve, 2500))\nreturn "done"'
const FAIL_CODE = 'await new Promise((resolve) => setTimeout(resolve, 2000))\nthrow new Error("broken")'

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

describe('open jobs', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let workRoot: string

  const chatRequest = (): Promise<HeldRequest> => takeRequest(setup, CHAT_PATH)

  // The text and the tooltip of the jobs tag; null while it does not show.
  const tagText = (): Promise<string | null> => browser.execute(() => document.querySelector('.jobs-tag')?.textContent?.trim() ?? null)
  const tagTooltip = (): Promise<string | null> => browser.execute(() => document.querySelector('.jobs-tag')?.getAttribute('title') ?? null)

  // The progress wheel of the jobs tag: whether it is a ring with a hole
  // (a job runs), and its filled part, to two decimals; null while the tag
  // does not show. The dash of the arc comes from its style: the value
  // that its transition goes to.
  const tagWheel = (): Promise<{ hole: boolean, filled: number } | null> => browser.execute(() => {
    const wheel = document.querySelector('.jobs-tag__wheel')
    if (!wheel) return null
    const arc = wheel.querySelector<SVGCircleElement>('.jobs-tag__arc')
    if (!arc) return { hole: false, filled: wheel.querySelector('.jobs-tag__disc') ? 1 : 0 }
    const [dash, length] = arc.style.strokeDasharray.split(/[\s,]+/).map((value) => parseFloat(value))
    return { hole: true, filled: Math.round(dash / length * 100) / 100 }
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
    setup = await startMockProviderApp(CALLER)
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
    // Two of the three jobs end soon after the start: they are done.
    await waitForValue(browser, 'the jobs tag once two jobs ended', tagText, '2 done · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, filled: 0.67 })
    await pointerClick(browser, '.jobs-tag')
    const longRow = row(jobIds, 0, LONG_CODE, 'running', 'Running')
    const failedRow = row(jobIds, 2, FAIL_CODE, 'failed', 'Failed · waits for a reply')
    await waitForValue(browser, 'the rows once two jobs ended', jobRows, [
      longRow,
      row(jobIds, 1, DONE_CODE, 'finished', 'Finished · waits for a reply'),
      failedRow,
    ])
    // The two jobs that ended deleted their run folders.
    const program = await runningProgram(browser, workRoot)

    await pointerClick(browser, `.jobs-popup__job[data-job-id="${jobIds[1]}"] .jobs-popup__cancel`)
    await waitForValue(browser, 'the rows after one cancel', jobRows, [longRow, failedRow])
    // The cancelled job leaves the batch: it is not done.
    expect(await tagText()).toBe('1 done · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, filled: 0.5 })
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
      await waitForValue(browser, `${overlay} after Escape`, () => browser.execute((selector) => document.querySelector(selector) !== null, overlay), false)
      expect(await jobRows()).toStrictEqual([longRow, failedRow])
    }
    await browser.execute(() => document.querySelector<HTMLElement>('.jobs-popup__cancel-all')?.focus())
    await browser.keys([Key.Escape])
    await waitForValue(browser, 'the popup after Escape', jobRows, null)
    expect(await focusedArea(browser)).toBe('editor')
    await pointerClick(browser, '.jobs-tag')
    await waitForValue(browser, 'the popup open again', jobRows, [longRow, failedRow])

    // Keep Jobs leaves the jobs, and the popup open under the question.
    await pointerClick(browser, '.jobs-popup__cancel-all')
    await waitForValue(browser, 'the question of Cancel All', () => promptMessage(browser), CANCEL_ALL_JOBS_QUESTION)
    expect(await promptButtons(browser)).toStrictEqual(['Keep Jobs', 'Cancel Jobs'])
    await pointerClick(browser, '.confirm-btn--cancel')
    await waitForValue(browser, 'no question after Keep Jobs', () => promptMessage(browser), null)
    expect(await jobRows()).toStrictEqual([longRow, failedRow])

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
  // job that ended keeps its result, and stays done.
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
    expect(await tagWheel()).toStrictEqual({ hole: true, filled: 0.33 })
    await waitForValue(browser, 'run folders of the jobs that run', async () => (await filesIn(workRoot)).length, 2)

    await submit(browser, 'Only keep the second one.')
    const third = await chatRequest()
    await pointerClick(browser, '.jobs-tag')
    const bRow = row(jobIds, 1, LONG_CODE, 'running', 'Running')
    const doneRow = row(jobIds, 2, DONE_CODE, 'finished', 'Finished · waits for a reply')
    await waitForValue(browser, 'the rows in the reply to the next message', jobRows, [row(jobIds, 0, LONG_CODE, 'running', 'Running'), bRow, doneRow])

    sendToolCalls(third.reply, [openAiToolCall('call_cancel_a', 'job_cancel', { jobs: `${a} ${done}` })])
    const fourth = await chatRequest()
    expect(toolResult(fourth, 'call_cancel_a')).toBe(jobCancelText([namedJob(a, 1, LONG_CODE, 'cancelled'), namedJob(done, 3, DONE_CODE, 'finished')], [a], 1))
    await waitForValue(browser, 'the rows after the first job_cancel', jobRows, [bRow, doneRow])
    expect(await tagText()).toBe('1 done · 1 running')
    expect(await tagWheel()).toStrictEqual({ hole: true, filled: 0.5 })
    expect(await tagTooltip()).toBe('1 of 2 jobs done.\nOpen jobs of this tab: 1 running, 1 waiting for a reply.\nClick to see them, or to cancel them.')
    await waitForValue(browser, 'run folders after the first job_cancel', async () => (await filesIn(workRoot)).length, 1)

    sendToolCalls(fourth.reply, [openAiToolCall('call_cancel_b', 'job_cancel', { jobs: b })])
    const fifth = await chatRequest()
    expect(toolResult(fifth, 'call_cancel_b')).toBe(jobCancelText([namedJob(b, 2, LONG_CODE, 'cancelled')], [b], 0))
    await waitForValue(browser, 'the rows after the second job_cancel', jobRows, [doneRow])
    expect(await tagText()).toBe('1 done')
    expect(await tagWheel()).toStrictEqual({ hole: false, filled: 1 })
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
    await waitForValue(browser, 'the jobs tag after Cancel Job', tagText, '1 running')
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

  it('shows a full disc in the jobs tag when no job of the batch runs, and keeps the done count when a reply gets a result', async () => {
    await submit(browser, 'Run two.')
    const first = await chatRequest()
    sendToolCalls(first.reply, [evalCall('call_done', DONE_CODE), evalCall('call_fail', FAIL_CODE)])
    const second = await chatRequest()
    const doneJob = startedJob(second, 'call_done')
    // With no job that runs, the wheel is a full disc.
    await waitForValue(browser, 'the jobs tag once both jobs ended', tagText, '2 done')
    expect(await tagWheel()).toStrictEqual({ hole: false, filled: 1 })

    // A wait for one job gets its result: the job leaves the open jobs, but
    // not the done count.
    await pointerClick(browser, '.jobs-tag')
    sendToolCalls(second.reply, [openAiToolCall('call_wait', 'jobs_wait', { jobs: doneJob })])
    const third = await chatRequest()
    await waitForValue(browser, 'the open job after the wait', async () => (await jobRows())?.map(({ title }) => title) ?? null, ['Job 2'])
    expect(await tagText()).toBe('2 done')
    expect(await tagWheel()).toStrictEqual({ hole: false, filled: 1 })

    // The last result empties the list, and the tag goes.
    sendToolCalls(third.reply, [waitCall('call_wait_rest')])
    const fourth = await chatRequest()
    await waitForValue(browser, 'the jobs tag after the last wait', tagText, null)
    await expectReplyEnd(setup, CALLER, fourth)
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
})
