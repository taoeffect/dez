import sbp from '@sbp/sbp'
import { ref } from 'vue'
import { cleanupAppName, cleanupChoice, cleanupNoun, type CleanupKind, type UnusedFiles, type UnusedFilesDeleted } from '../../model/chat/unusedFiles'
import { byteSizeText } from '../../utils/byteSize'
import type { ToastData } from '../toast/selectors'

// The cleanup row of Settings › General › Storage, "Unreferenced files
// and apps", with one button for each kind: the scan with its progress,
// the prompt with the count and the size, the delete, and the toast that
// tells the result. The prompt has a checkbox that counts the conversation
// history as references: the user sees the count and the size of each
// choice. The file work is in `dez.controller/unusedFiles/*`.

/** The cleanup that runs, with the part of its scan that is done, from 0
 *  to 1 (it stays 1 during the prompt and the delete); `null` while none
 *  runs. One for both kinds, so that each button is off while the other
 *  cleanup runs. It is here and not in SettingsView.vue because a cleanup
 *  goes on when the user closes Settings: a Settings that opens again must
 *  show the bar and keep the buttons off. */
export const runningCleanup = ref<{ kind: CleanupKind, progress: number } | null>(null)

/** The label of the button of each cleanup in Settings › General. */
export const CLEANUP_BUTTONS: Readonly<Record<CleanupKind, string>> = {
  files: 'Delete Unreferenced Files',
  apps: 'Delete Unreferenced Apps',
}

/** The label of the checkbox of each prompt of a cleanup. */
export const COUNT_HISTORY_LABEL = 'Count conversation history as references'

// `1 file`, `12 files`.
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

// `2 unreferenced files`, or `2 unreferenced apps (notes, timer)`.
function unreferenced(kind: CleanupKind, files: UnusedFiles['files']): string {
  if (kind === 'files') return counted(files.length, 'unreferenced file')
  const names = files.flatMap((file) => cleanupAppName(file) ?? [])
  return `${counted(names.length, 'unreferenced app')} (${names.join(', ')})`
}

/** The text of the prompt that comes after a scan that found something,
 *  for the choice of the checkbox (`countHistory`): the count and the size
 *  of what Yes deletes. The question of the apps names each app, as an app
 *  is the work of a model for the user and not a copy of a file. When the
 *  conversation history names every candidate and the box is checked, Yes
 *  deletes nothing: the text tells that, and how to delete them. */
export function deleteQuestion(unused: UnusedFiles, countHistory: boolean): string {
  const { files, bytes } = cleanupChoice(unused, countHistory)
  if (files.length === 0) {
    const all = cleanupChoice(unused, false)
    const one = all.files.length === 1
    const them = one ? 'it' : 'them'
    return `The conversation history names ${one ? 'the' : 'each of the'} ${unreferenced(unused.kind, all.files)}, which ${one ? 'takes' : 'take'} ${byteSizeText(all.bytes)}. Dez keeps ${them} while the box is checked: uncheck the box to delete ${them}.`
  }
  const what = unreferenced(unused.kind, files)
  const size = `This frees ${byteSizeText(bytes)}, and it cannot be undone.`
  if (unused.kind === 'files') return `Are you sure you want to delete ${what}? ${size}`
  return `Are you sure you want to delete ${what} with all ${files.length === 1 ? 'its' : 'their'} files? ${size}`
}

/** The toast that tells what a delete of a cleanup of the kind `kind` did.
 *  One with a file or an app that could not be deleted stays until the
 *  user closes it. */
export function deletedToast(kind: CleanupKind, { deleted, bytes, inUse, failed }: UnusedFilesDeleted): ToastData {
  const noun = cleanupNoun(kind)
  const sentences = [deleted > 0 ? `Deleted ${counted(deleted, `unreferenced ${noun}`)} (${byteSizeText(bytes)}).` : `Deleted no ${kind}.`]
  if (inUse > 0) sentences.push(`Kept ${counted(inUse, noun)} now in use.`)
  if (failed > 0) {
    sentences.push(`Could not delete ${counted(failed, noun)}: the system did not let Dez delete ${failed === 1 ? 'it' : 'them'}. Help › Developer Console shows why. Fix that, and click ${CLEANUP_BUTTONS[kind]} again.`)
  }
  const message = sentences.join(' ')
  if (failed > 0) return { title: `Unreferenced ${kind}`, message, variant: 'warning' }
  return { message, variant: deleted > 0 ? 'success' : 'default', duration: 5000 }
}

/** Runs one cleanup of the kind `kind`: scans for the stored files and the
 *  cache entries, or for the apps, that nothing uses, asks the user with
 *  the count and the size of each choice of the checkbox, and deletes the
 *  choice on a yes. Asks nothing when neither choice has anything. Does
 *  nothing while a cleanup runs. */
export async function deleteUnreferenced(kind: CleanupKind): Promise<void> {
  if (runningCleanup.value !== null) return
  runningCleanup.value = { kind, progress: 0 }
  try {
    const unused = await sbp('dez.controller/unusedFiles/find', kind, (fraction: number) => {
      runningCleanup.value = { kind, progress: fraction }
    }) as UnusedFiles
    if (cleanupChoice(unused, false).files.length === 0) {
      sbp('dez.ui/toast', 'app-global', { message: `No unreferenced ${kind} found`, duration: 5000 })
      return
    }
    // Checked at each prompt: the safe choice keeps what a history names.
    const countHistory = ref(true)
    const confirmed = await sbp('dez.ui/confirm', {
      message: () => deleteQuestion(unused, countHistory.value),
      checkbox: { label: COUNT_HISTORY_LABEL, checked: countHistory },
    }) as boolean | null
    if (!confirmed) return
    const result = await sbp('dez.controller/unusedFiles/delete', unused, countHistory.value) as UnusedFilesDeleted
    sbp('dez.ui/toast', 'app-global', deletedToast(kind, result))
  } catch {
    // The controller logged the failure and showed an error toast.
  } finally {
    runningCleanup.value = null
  }
}
