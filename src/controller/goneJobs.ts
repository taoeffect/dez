import sbp from '@sbp/sbp'
import { conversationJobStartIds } from '../model/chat/jobStarts'
import type { Tab } from '../model/chat/types'
import type { ConversationJobs, StoredJob } from '../model/persistence/types'
import { ENDED_JOB_CANCEL_TEXT, RUNNING_JOB_CANCEL_TEXT } from '../model/tools/jobs'
import { seriesText } from '../utils/seriesText'

// An edit of the user can take out the start of an open job: the block of
// its call (a delete of the chip, Select All and a delete, a cut, a role
// switch of the reply to a message), or the notes of a compaction that list
// it. The job still runs, or holds its result for a reply of the tab, with
// no text in the conversation that tells of it. So Dez asks whether to end
// it. The editor tells which starts an edit took out
// (`goneJobStarts`, view/editor/jobStartEdits.ts).

// The checks take turns in one queue: a prompt that opens closes the open
// one with no answer (`dez.ui/confirm`).
const QUEUE = 'dez.controller/jobs/checkGone'

// The jobs of each tab that the user chose to keep (the Keep button) after
// their start went, by tab id: an undo and a redo of the edit ask no second
// time.
const keptByTab = new Map<string, Set<string>>()

/** The question after an edit that took out the start of the open jobs
 *  `jobs`, one paragraph (the confirm prompt keeps no line break), with
 *  its buttons. Keep is the default button: the prompt can open while the
 *  user types (a typed key over the chip of a call), and the next key must
 *  not end a job or drop its result. */
export function goneJobsQuestion(jobs: readonly Pick<StoredJob, 'number' | 'tool'>[]): { message: string, confirmLabel: string, cancelLabel: string, defaultButton: 'cancel' } {
  const one = jobs.length === 1
  const names = seriesText(jobs.map(({ number, tool }) => `job ${number} (${tool})`), 'and')
  return {
    message: `Your edit took out the start of ${names}, which ${one ? 'is' : 'are'} still open. Cancel ${one ? 'it' : 'them'}? `
      + `${RUNNING_JOB_CANCEL_TEXT} ${ENDED_JOB_CANCEL_TEXT} `
      + 'A job that you keep gives its result to a reply of this tab.',
    confirmLabel: one ? 'Cancel Job' : 'Cancel Jobs',
    cancelLabel: one ? 'Keep Job' : 'Keep Jobs',
    defaultButton: 'cancel',
  }
}

// The jobs of `ids` that are open in the tab `tabId`, that the user did not
// keep, and whose start is not in the sections of the tab: the store holds
// the doc of the latest edit, which can be an undo that brought a start
// back. Also drops the kept ids that are no longer open.
function goneOpenJobs(tabId: string, ids: readonly string[]): StoredJob[] {
  const tab = sbp('dez.model/tab', tabId) as Tab | null
  if (!tab) return []
  const open = (sbp('dez.model/openJobs/get', tab.conversationId) as ConversationJobs | null)?.jobs ?? []
  const kept = keptByTab.get(tabId)
  if (kept) {
    for (const id of kept) if (!open.some((job) => job.id === id)) kept.delete(id)
    if (kept.size === 0) keptByTab.delete(tabId)
  }
  const named = open.filter((job) => ids.includes(job.id) && !kept?.has(job.id))
  if (named.length === 0) return []
  const starts = conversationJobStartIds(tab.sections)
  return named.filter((job) => !starts.has(job.id))
}

export default sbp('sbp/selectors/register', {
  // The editor calls it after an edit of the user that took out the starts
  // of the jobs `ids` in the tab `tabId`, once the store holds that edit.
  // It asks whether to end the open ones (`goneJobsQuestion`). It checks
  // the jobs again after the answer: Yes ends the ones that are still open
  // and still have no start (`dez.stream/cancelJobs`), Keep keeps them,
  // with no second question for them. A prompt that closes with no answer
  // (Esc, Close Tab, a click outside it, or another prompt that takes its
  // place) keeps them too, but the user chose nothing, so the next edit
  // that takes out their start asks again.
  'dez.controller/jobs/checkGone' (tabId: string, ids: readonly string[]): Promise<void> {
    return sbp('okTurtles.eventQueue/queueEvent', QUEUE, async (): Promise<void> => {
      const tabIds = sbp('dez.model/tabs/ids') as string[]
      for (const keptTab of keptByTab.keys()) if (!tabIds.includes(keptTab)) keptByTab.delete(keptTab)
      const gone = goneOpenJobs(tabId, ids)
      if (gone.length === 0) return
      const answer = await sbp('dez.ui/confirm', goneJobsQuestion(gone)) as boolean | null
      if (answer === null) return
      const still = goneOpenJobs(tabId, gone.map((job) => job.id)).map((job) => job.id)
      if (still.length === 0) return
      if (answer) {
        sbp('dez.stream/cancelJobs', tabId, still)
        return
      }
      const kept = keptByTab.get(tabId) ?? new Set<string>()
      for (const id of still) kept.add(id)
      keptByTab.set(tabId, kept)
    }) as Promise<void>
  },
})
