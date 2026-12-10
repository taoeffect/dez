import { Transaction } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import { textJobStartIds } from '../../model/chat/jobStarts'
import { sectionMemo, sectionSpans } from './sectionSpans'

// The ids of the jobs whose start each section holds, kept by section key:
// an edit reads again only the sections that it changed.
const startIdsOf = sectionMemo((key) => textJobStartIds(key.role, key.text, key.first))

/** Whether one of `transactions` is an edit of the user (a `userEvent`). */
export function hasUserEdit(transactions: readonly Transaction[]): boolean {
  return transactions.some((tr) => tr.annotation(Transaction.userEvent) !== undefined)
}

/** The ids of the jobs whose start `update` took out of the doc: each start
 *  that a section held before the update, and that no section holds after
 *  it. Only an update with an edit of the user counts (a `userEvent`, as in
 *  `editsAgentText`): the stream, the tools, and the syncs from the store
 *  never take out a start that the user did not ask for. A job whose start
 *  was not in the doc before the edit (a restored job whose block lost its
 *  start text) is never in the list. */
export function goneJobStarts(update: Pick<ViewUpdate, 'startState' | 'state' | 'transactions'>): string[] {
  if (!hasUserEdit(update.transactions)) return []
  const before = sectionSpans(update.startState)
  const after = sectionSpans(update.state)
  if (before === after) return []
  const left = new Set(after.flatMap(({ key }) => startIdsOf(key)))
  const gone = new Set<string>()
  for (const { key } of before) {
    for (const id of startIdsOf(key)) if (!left.has(id)) gone.add(id)
  }
  return [...gone]
}
