import sbp from '@sbp/sbp'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import type { CleanupKind, UnusedFiles, UnusedFilesDeleted } from '../../model/chat/unusedFiles'
import type { ToastData } from '../toast/selectors'
import { COUNT_HISTORY_LABEL, deleteQuestion, deleteUnreferenced, deletedToast, runningCleanup } from './unusedFiles'

const twoFiles: UnusedFiles = {
  kind: 'files',
  files: [
    { root: 'app', path: 'assets/images/a.png', size: 1024 * 1024 },
    { root: 'cache', path: 'work/b', size: 3 * 1024 * 1024 },
  ],
  historyNamed: [],
}

// The scan of the apps `names`, and of the apps `historyNames` that only a
// conversation history names.
function apps (names: string[], size = 1024, historyNames: string[] = []): UnusedFiles {
  const refs = (list: string[]) => list.map((name) => ({ root: 'app' as const, path: `apps/${name}`, size }))
  return { kind: 'apps', files: refs(names), historyNamed: refs(historyNames) }
}

// Two files that no text names, and one that only a conversation history
// names.
const historyFiles: UnusedFiles = { ...twoFiles, historyNamed: [{ root: 'app', path: 'assets/images/c.png', size: 2 * 1024 * 1024 }] }

// What the stub selectors below give, and what they were asked for. Reset
// in beforeEach.
let findCalls: Array<{ kind: CleanupKind, progress: (fraction: number) => void, finish: (unused: UnusedFiles) => void, fail: () => void }> = []
let confirmCalls: Array<{ message: () => string, checkbox: { label: string, checked: Ref<boolean> }, answer: (confirmed: boolean) => void }> = []
let deleteCalls: Array<{ unused: UnusedFiles, countHistory: boolean }> = []
let deleteResult: UnusedFilesDeleted = { deleted: 2, bytes: 4 * 1024 * 1024, inUse: 0, failed: 0 }
let toasts: ToastData[] = []

sbp('sbp/selectors/register', {
  'dez.controller/unusedFiles/find' (kind: CleanupKind, progress: (fraction: number) => void): Promise<UnusedFiles> {
    return new Promise((resolve, reject) => {
      findCalls.push({ kind, progress, finish: resolve, fail: () => reject(new Error('Permission denied')) })
    })
  },
  async 'dez.controller/unusedFiles/delete' (unused: UnusedFiles, countHistory: boolean): Promise<UnusedFilesDeleted> {
    deleteCalls.push({ unused, countHistory })
    return deleteResult
  },
  'dez.ui/confirm' ({ message, checkbox }: { message: () => string, checkbox: { label: string, checked: Ref<boolean> } }): Promise<boolean> {
    return new Promise((resolve) => {
      confirmCalls.push({ message, checkbox, answer: resolve })
    })
  },
  'dez.ui/toast' (_area: string, toast: ToastData): void {
    toasts.push(toast)
  },
})

beforeEach(() => {
  findCalls = []
  confirmCalls = []
  deleteCalls = []
  deleteResult = { deleted: 2, bytes: 4 * 1024 * 1024, inUse: 0, failed: 0 }
  toasts = []
})

describe('deleteQuestion', () => {
  it('states the count of the files and the size that the delete frees', () => {
    expect(deleteQuestion(twoFiles, true)).toBe('Are you sure you want to delete 2 unreferenced files? This frees 4.0 MB, and it cannot be undone.')
    expect(deleteQuestion({ kind: 'files', files: [{ root: 'app', path: 'assets/images/a.png', size: 300 }], historyNamed: [] }, true))
      .toBe('Are you sure you want to delete 1 unreferenced file? This frees 300 B, and it cannot be undone.')
  })

  it('names each app, with the size that the delete frees', () => {
    expect(deleteQuestion(apps(['notes']), true))
      .toBe('Are you sure you want to delete 1 unreferenced app (notes) with all its files? This frees 1 KB, and it cannot be undone.')
    expect(deleteQuestion(apps(['notes', 'timer']), true))
      .toBe('Are you sure you want to delete 2 unreferenced apps (notes, timer) with all their files? This frees 2 KB, and it cannot be undone.')
  })

  // The user must see each app that the delete takes: no "and 2 more".
  it('names every app of a long list', () => {
    const names = Array.from({ length: 12 }, (_, index) => `a${index}`)
    expect(deleteQuestion(apps(names, 1), true))
      .toBe('Are you sure you want to delete 12 unreferenced apps (a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11) with all their files? This frees 12 B, and it cannot be undone.')
  })

  it('takes in what only a conversation history names only when the box is not checked', () => {
    expect(deleteQuestion(historyFiles, true)).toBe('Are you sure you want to delete 2 unreferenced files? This frees 4.0 MB, and it cannot be undone.')
    expect(deleteQuestion(historyFiles, false)).toBe('Are you sure you want to delete 3 unreferenced files? This frees 6.0 MB, and it cannot be undone.')
    expect(deleteQuestion(apps(['notes'], 1024, ['timer']), false))
      .toBe('Are you sure you want to delete 2 unreferenced apps (notes, timer) with all their files? This frees 2 KB, and it cannot be undone.')
  })

  // With the box checked, Yes deletes nothing: the text must not ask
  // whether to delete 0 files.
  it('tells how to delete the candidates when a conversation history names each of them', () => {
    expect(deleteQuestion({ ...historyFiles, files: [] }, true))
      .toBe('The conversation history names the 1 unreferenced file, which takes 2.0 MB. Dez keeps it while the box is checked: uncheck the box to delete it.')
    expect(deleteQuestion(apps([], 1024, ['notes', 'timer']), true))
      .toBe('The conversation history names each of the 2 unreferenced apps (notes, timer), which take 2 KB. Dez keeps them while the box is checked: uncheck the box to delete them.')
  })
})

describe('deletedToast', () => {
  it('tells the count and the freed size, and goes away', () => {
    expect(deletedToast('files', { deleted: 12, bytes: 50_646_221, inUse: 0, failed: 0 }))
      .toStrictEqual({ message: 'Deleted 12 unreferenced files (48.3 MB).', variant: 'success', duration: 5000 })
    expect(deletedToast('files', { deleted: 1, bytes: 2048, inUse: 0, failed: 0 }).message).toBe('Deleted 1 unreferenced file (2 KB).')
    expect(deletedToast('apps', { deleted: 1, bytes: 2048, inUse: 0, failed: 0 }).message).toBe('Deleted 1 unreferenced app (2 KB).')
  })

  it('tells what stays because a text names it again', () => {
    expect(deletedToast('files', { deleted: 3, bytes: 10, inUse: 1, failed: 0 }))
      .toStrictEqual({ message: 'Deleted 3 unreferenced files (10 B). Kept 1 file now in use.', variant: 'success', duration: 5000 })
    expect(deletedToast('apps', { deleted: 0, bytes: 0, inUse: 2, failed: 0 }))
      .toStrictEqual({ message: 'Deleted no apps. Kept 2 apps now in use.', variant: 'default', duration: 5000 })
  })

  it('stays open as a warning that names the button of its cleanup when something could not be deleted', () => {
    expect(deletedToast('files', { deleted: 3, bytes: 10, inUse: 1, failed: 2 })).toStrictEqual({
      title: 'Unreferenced files',
      message: 'Deleted 3 unreferenced files (10 B). Kept 1 file now in use. Could not delete 2 files: the system did not let Dez delete them. '
        + 'Help › Developer Console shows why. Fix that, and click Delete Unreferenced Files again.',
      variant: 'warning',
    })
    expect(deletedToast('apps', { deleted: 0, bytes: 0, inUse: 0, failed: 1 })).toStrictEqual({
      title: 'Unreferenced apps',
      message: 'Deleted no apps. Could not delete 1 app: the system did not let Dez delete it. '
        + 'Help › Developer Console shows why. Fix that, and click Delete Unreferenced Apps again.',
      variant: 'warning',
    })
  })
})

describe('deleteUnreferenced', () => {
  it('shows the progress of the scan, asks, deletes on a yes, and tells the result', async () => {
    const run = deleteUnreferenced('files')
    expect(findCalls.map((call) => call.kind)).toEqual(['files'])
    expect(runningCleanup.value).toStrictEqual({ kind: 'files', progress: 0 })

    findCalls[0].progress(0.5)
    expect(runningCleanup.value).toStrictEqual({ kind: 'files', progress: 0.5 })
    findCalls[0].progress(1)
    findCalls[0].finish(twoFiles)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))

    // The run goes on while the prompt is open.
    expect(runningCleanup.value).toStrictEqual({ kind: 'files', progress: 1 })
    expect(confirmCalls.map((call) => [call.message(), call.checkbox.label, call.checkbox.checked.value])).toEqual([[deleteQuestion(twoFiles, true), COUNT_HISTORY_LABEL, true]])
    expect(deleteCalls).toEqual([])

    confirmCalls[0].answer(true)
    await run

    expect(deleteCalls).toEqual([{ unused: twoFiles, countHistory: true }])
    expect(toasts).toStrictEqual([{ message: 'Deleted 2 unreferenced files (4.0 MB).', variant: 'success', duration: 5000 }])
    expect(runningCleanup.value).toBeNull()
  })

  it('asks with the names of the apps, and tells the result of a delete of apps', async () => {
    const found = apps(['notes', 'timer'])
    deleteResult = { deleted: 2, bytes: 2 * 1024, inUse: 0, failed: 0 }
    const run = deleteUnreferenced('apps')
    expect(findCalls.map((call) => call.kind)).toEqual(['apps'])
    expect(runningCleanup.value).toStrictEqual({ kind: 'apps', progress: 0 })
    findCalls[0].finish(found)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    expect(confirmCalls[0].message()).toBe(deleteQuestion(found, true))

    confirmCalls[0].answer(true)
    await run

    expect(deleteCalls).toEqual([{ unused: found, countHistory: true }])
    expect(toasts).toStrictEqual([{ message: 'Deleted 2 unreferenced apps (2 KB).', variant: 'success', duration: 5000 }])
    expect(runningCleanup.value).toBeNull()
  })

  it('deletes nothing on a no', async () => {
    const run = deleteUnreferenced('files')
    findCalls[0].finish(twoFiles)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    confirmCalls[0].answer(false)
    await run

    expect(deleteCalls).toEqual([])
    expect(toasts).toEqual([])
    expect(runningCleanup.value).toBeNull()
  })

  // The prompt draws the text again when the user toggles the box: the
  // text and the delete follow the state of the box.
  it('asks with the choice of the box, and deletes that choice', async () => {
    const run = deleteUnreferenced('files')
    findCalls[0].finish(historyFiles)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    const [{ message, checkbox, answer }] = confirmCalls
    expect(message()).toBe(deleteQuestion(historyFiles, true))

    checkbox.checked.value = false
    expect(message()).toBe(deleteQuestion(historyFiles, false))
    answer(true)
    await run

    expect(deleteCalls).toEqual([{ unused: historyFiles, countHistory: false }])
  })

  it('asks when only a conversation history names the candidates', async () => {
    const onlyHistory = { ...historyFiles, files: [] }
    deleteResult = { deleted: 0, bytes: 0, inUse: 0, failed: 0 }
    const run = deleteUnreferenced('files')
    findCalls[0].finish(onlyHistory)
    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    expect(confirmCalls[0].message()).toBe(deleteQuestion(onlyHistory, true))
    confirmCalls[0].answer(true)
    await run

    expect(deleteCalls).toEqual([{ unused: onlyHistory, countHistory: true }])
    expect(toasts).toStrictEqual([{ message: 'Deleted no files.', variant: 'default', duration: 5000 }])
  })

  it.each(['files', 'apps'] as const)('asks nothing when the scan of the %s finds nothing', async (kind) => {
    const run = deleteUnreferenced(kind)
    findCalls[0].finish({ kind, files: [], historyNamed: [] })
    await run

    expect(confirmCalls).toEqual([])
    expect(toasts).toStrictEqual([{ message: `No unreferenced ${kind} found`, duration: 5000 }])
    expect(runningCleanup.value).toBeNull()
  })

  // The two buttons share one run: a scan of the apps while the files are
  // deleted would wait in the queue of the controller with no bar.
  it('starts no second cleanup of either kind while one runs', async () => {
    const run = deleteUnreferenced('files')
    await deleteUnreferenced('files')
    await deleteUnreferenced('apps')

    expect(findCalls.map((call) => call.kind)).toEqual(['files'])
    expect(runningCleanup.value).toStrictEqual({ kind: 'files', progress: 0 })

    findCalls[0].finish({ kind: 'files', files: [], historyNamed: [] })
    await run
  })

  // The controller showed the error toast: the run ends with no prompt and
  // no second toast, and the buttons work again.
  it('ends the run when the scan fails', async () => {
    const run = deleteUnreferenced('apps')
    findCalls[0].fail()
    await run

    expect(confirmCalls).toEqual([])
    expect(toasts).toEqual([])
    expect(runningCleanup.value).toBeNull()

    const again = deleteUnreferenced('files')
    expect(findCalls).toHaveLength(2)
    findCalls[1].finish({ kind: 'files', files: [], historyNamed: [] })
    await again
  })
})
