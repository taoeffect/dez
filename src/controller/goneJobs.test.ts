import sbp from '@sbp/sbp'
import '@sbp/okturtles.eventqueue'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { invokeBlock } from '../model/chat/testing'
import type { Section, Tab } from '../model/chat/types'
import type { StoredJob } from '../model/persistence/types'
// Side-effect imports: register the dez.model/* selectors and the selector
// under test.
import '../model/state/index'
import { goneJobsQuestion } from './goneJobs'

// What the stubs saw: the questions of the confirm prompt, and the cancels.
let questions: { message: string, confirmLabel?: string, cancelLabel?: string }[] = []
let cancels: string[][] = []
// The answer of the prompt (`null`: it closed with no button), and what the
// user does while it is open.
let confirmed: boolean | null = false
let whileAsked: () => void = () => {}

sbp('sbp/selectors/register', {
  async 'dez.persistence/saveAppState' (): Promise<void> {},
  async 'dez.persistence/saveConversation' (): Promise<void> {},
  async 'dez.ui/confirm' (question: { message: string, confirmLabel?: string, cancelLabel?: string }): Promise<boolean | null> {
    questions.push(question)
    whileAsked()
    return confirmed
  },
  'dez.stream/cancelJobs' (tabId: string, ids: readonly string[]): string[] {
    cancels.push([...ids])
    const tab = sbp('dez.model/tab', tabId) as Tab
    const record = sbp('dez.model/openJobs/get', tab.conversationId) as { jobs?: StoredJob[] } | null
    sbp('dez.model/openJobs/set', tab.conversationId, { jobs: (record?.jobs ?? []).filter((job) => !ids.includes(job.id)) })
    return [...ids]
  },
})

function job(id: string, number: number, tool = 'model_invoke'): StoredJob {
  return { id, number, tool, label: '', inputs: [], hidesAssets: true, timeoutMs: 60_000 }
}

function sections(reply: string): Section[] {
  return [
    { id: 'u1', role: 'user', content: [{ kind: 'text', text: 'Make a cat.' }] },
    { id: 'a1', role: 'agent', content: [{ kind: 'text', text: reply }] },
  ]
}

// A tab whose reply started the jobs `j-aaaa` and `j-bbbb`, both open, and
// whose text now has the starts `starts`.
function tabWithJobs(starts: string[]): Tab {
  const tab = sbp('dez.model/tabs/create') as Tab
  sbp('dez.model/tabs/replaceSections', tab.id, sections(['The reply.', ...starts].join('\n')))
  sbp('dez.model/openJobs/set', tab.conversationId, { jobs: [job('j-aaaa', 1), job('j-bbbb', 2, 'video')] })
  return tab
}

const START_A = invokeBlock('j-aaaa', { number: 1 })

beforeEach(() => {
  setActivePinia(createPinia())
  questions = []
  cancels = []
  confirmed = false
  whileAsked = () => {}
})

describe('dez.controller/jobs/checkGone', () => {
  it('asks whether to end an open job whose start went, and ends it on Yes', async () => {
    const tab = tabWithJobs([])
    confirmed = true

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])

    expect(questions).toStrictEqual([goneJobsQuestion([job('j-aaaa', 1)])])
    expect(cancels).toStrictEqual([['j-aaaa']])
  })

  it('keeps the jobs on No, and does not ask again for them', async () => {
    const tab = tabWithJobs([])

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa', 'j-bbbb'])
    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])

    expect(questions).toStrictEqual([goneJobsQuestion([job('j-aaaa', 1), job('j-bbbb', 2, 'video')])])
    expect(cancels).toStrictEqual([])
  })

  // Esc, Close Tab, or another prompt closed the question: the user chose
  // nothing, so an undo and a redo of the edit ask again.
  it('keeps the jobs when the prompt closes with no answer, and asks again for them', async () => {
    const tab = tabWithJobs([])
    confirmed = null

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])
    confirmed = false
    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])
    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])

    expect(questions).toStrictEqual([goneJobsQuestion([job('j-aaaa', 1)]), goneJobsQuestion([job('j-aaaa', 1)])])
    expect(cancels).toStrictEqual([])
  })

  // An undo while the prompt is open puts the block back.
  it('ends no job whose start came back before the answer, and asks again when it goes again', async () => {
    const tab = tabWithJobs([])
    confirmed = true
    whileAsked = () => sbp('dez.model/tabs/replaceSections', tab.id, sections(`The reply.\n${START_A}`))

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])

    expect(questions).toHaveLength(1)
    expect(cancels).toStrictEqual([])

    whileAsked = () => {}
    sbp('dez.model/tabs/replaceSections', tab.id, sections('The reply.'))
    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa'])

    expect(questions).toHaveLength(2)
    expect(cancels).toStrictEqual([['j-aaaa']])
  })

  it('asks nothing for a job that is not open, or whose start is still in the conversation', async () => {
    const tab = tabWithJobs([START_A])

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-aaaa', 'j-zzzz'])

    expect(questions).toStrictEqual([])
  })

  // A restored job can have no start text at all: only the jobs that the
  // edit took out count.
  it('asks only for the jobs that the edit took out, not for the other open jobs with no start', async () => {
    const tab = tabWithJobs([])
    confirmed = true

    await sbp('dez.controller/jobs/checkGone', tab.id, ['j-bbbb'])

    expect(questions.map(({ confirmLabel }) => confirmLabel)).toStrictEqual(['Cancel Job'])
    expect(questions[0].message).toContain('job 2 (video)')
    expect(cancels).toStrictEqual([['j-bbbb']])
  })
})

describe('goneJobsQuestion', () => {
  it('names each job, fits its words and its buttons to one job or more, and makes Keep the default button', () => {
    const one = goneJobsQuestion([job('j-aaaa', 1)])
    const two = goneJobsQuestion([job('j-aaaa', 1), job('j-bbbb', 2, 'video')])

    expect(one.message).toMatch(/^Your edit took out the start of job 1 \(model_invoke\), which is still open\. Cancel it\? /)
    expect([one.confirmLabel, one.cancelLabel, one.defaultButton]).toStrictEqual(['Cancel Job', 'Keep Job', 'cancel'])
    expect(two.message).toMatch(/^Your edit took out the start of job 1 \(model_invoke\) and job 2 \(video\), which are still open\. Cancel them\? /)
    expect([two.confirmLabel, two.cancelLabel, two.defaultButton]).toStrictEqual(['Cancel Jobs', 'Keep Jobs', 'cancel'])
  })
})
