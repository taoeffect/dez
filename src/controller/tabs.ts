import sbp from '@sbp/sbp'
import type { Tab } from '../model/chat/types'
import type { ConversationData } from '../model/persistence/types'
import type { ConversationInfo } from '../model/state'
import { CONVERSATION_SAVE_EVENT } from '../model/state/events'
import { conversationWorkFolder } from '../model/tools/conversationWork'
import { ExplainedError, REPORT_ADVICE, errorText, rawErrorText } from '../utils/errorText'
import { safeFileName } from '../utils/fileName'

// True while the save dialog is open. A second Save request (for example the
// key and a menu item for the same shortcut) must not open a second dialog.
let saveDialogOpen = false

// The notices of `dez.controller/turnOnIncognito`. The e2e spec reads them,
// so a change of their wording breaks no spec.
export const INCOGNITO_STAYS_ON = 'Incognito stays on in this tab. If it went off, the next request would send the whole conversation, also the messages that went in incognito, with the system prompt and the tools of Dez, so the provider could tie all of it to Dez. To go on without incognito, copy the conversation and paste it into a new tab.'
export const INCOGNITO_TOO_LATE = 'Incognito can go on only in a tab that has sent no message and has no reply, as the provider can already tie this conversation to Dez. To start an incognito conversation, open a new tab and turn incognito on before you send your first message.'

// The work folder of a conversation goes with the conversation
// (model/tools/conversationWork.ts). A delete that fails leaves the folder
// to Delete Unreferenced Files, which deletes the folder of a conversation
// that is gone.
async function deleteWorkFolder(conversationId: string): Promise<void> {
  const folder = conversationWorkFolder(conversationId)
  if (!folder) return
  try {
    await sbp('dez.native/deleteAppFile', folder, 'app', { folder: true })
  } catch (error) {
    console.error('Failed to delete the work folder of a conversation:', error)
  }
}

// The question of a close whose save failed (`dez.controller/closeTab`).
function unsavedCloseQuestion(title: string): string {
  return `Dez could not save the conversation "${title}", so its file does not hold the newest text. After the close, only Reopen Closed Tab can bring that text back, until Dez quits. To keep the text, keep the tab open, and fix the cause (for example, the disk is full, or Dez has no permission to write to its folder), or use File › Save As Markdown… in the tab. Close the tab anyway?`
}

// Whether `dez.model/tabs/close` closes the tab `tabId`: it is open, and it
// is not the last tab, which stays open.
function tabCloses(tabId: string): boolean {
  const ids = sbp('dez.model/tabs/ids') as string[]
  return ids.length > 1 && ids.includes(tabId)
}

// The question of Delete… of the tab menu (`dez.controller/deleteConversation`
// with `confirmTitle`).
function deleteQuestion(title: string): string {
  return `Delete the conversation "${title}"? Dez deletes its file and its work folder, and closes its tab. A reply or a job that runs in it stops. This cannot be undone.`
}

// The file of the conversation `id` as the UI shows it, for a text that
// tells the user to find the file by hand. Null when the path cannot be
// read (`dez.persistence/conversationFilePath` logs why): the text then
// names no place, and the toast that holds it still shows.
async function shownConversationFile(id: string): Promise<string | null> {
  try {
    return sbp('dez.controller/displayPath', await sbp('dez.persistence/conversationFilePath', id)) as string
  } catch {
    return null
  }
}

// The text of the open save error toast of each conversation
// (`onConversationSave`).
const saveErrorTexts = new Map<string, string>()

function saveErrorGroup(conversationId: string): string {
  return `conversation-save:${conversationId}`
}

// Closes the save error toast of `conversationId`: a save of it worked, or
// no tab shows it any more (a delete, a close), so no save of it runs again
// and the toast would wait for nothing.
function forgetSaveError(conversationId: string): void {
  if (saveErrorTexts.delete(conversationId)) sbp('dez.ui/closeToasts', 'app-global', saveErrorGroup(conversationId))
}

// One sticky error toast for each conversation whose save failed, until a
// save of it works, or its last tab goes (`forgetSaveError`). A save that
// fails again with the same text keeps the toast as it is: the editor saves
// at each pause of the typing, and a toast that comes again each time is
// noise (a toast that the user closed stays closed). A new text (other
// details, a new title) replaces the toast.
function onConversationSave(conversationId: string, title: string, error: unknown): void {
  if (error === null) {
    forgetSaveError(conversationId)
    return
  }
  const message = errorText(`The system did not let Dez write the file of the conversation "${title}", so its newest text is not on the disk. Keep Dez open: Dez still has the text. The details tell why (for example, the disk is full, or Dez has no permission to write to its folder). Fix that. Dez tries again at the next change of the conversation, and this message goes when a save works. To keep a copy in another folder now, use File › Save As Markdown… in its tab.`, rawErrorText(error))
  if (saveErrorTexts.get(conversationId) === message) return
  const group = saveErrorGroup(conversationId)
  // A toast of a group does not replace the open one of that group.
  sbp('dez.ui/closeToasts', 'app-global', group)
  saveErrorTexts.set(conversationId, message)
  sbp('dez.ui/toast', 'app-global', { title: 'Could not save the conversation', message, variant: 'error', group })
}

/** Starts the error toasts of the conversation saves that fail
 *  (`CONVERSATION_SAVE_EVENT`). */
export function startSaveErrorToasts(): void {
  sbp('okTurtles.events/on', CONVERSATION_SAVE_EVENT, onConversationSave)
}

export function stopSaveErrorToasts(): void {
  sbp('okTurtles.events/off', CONVERSATION_SAVE_EVENT, onConversationSave)
  saveErrorTexts.clear()
}

export default sbp('sbp/selectors/register', {
  // Every "new tab" path (the `+` button, the keys, the File menu) calls
  // this, so the user can type in the new tab at once. On Linux the menu
  // accelerator takes the key before the page key handler, so the focus
  // must be here and not in a key handler.
  'dez.controller/newTab' (): Tab {
    const tab = sbp('dez.model/tabs/create') as Tab
    sbp('dez.editor/focus')
    return tab
  },

  // The tab keys (Previous Tab, Next Tab, Tab 1–9), their menu items, and a
  // click on a tab call this, so the keys after a switch (Home, End, Page
  // Up, Page Down) move in the doc of the tab, not in the page or the tab
  // strip. As with `newTab`, the Linux menu accelerator takes the key before
  // the page key handler, so the focus must be here. A focused text field
  // outside the editor (the find field) keeps the focus, so a search can go
  // on in the next tab after a tab key. A click never finds such a field: a
  // tab takes no focus, so the press of the click took the focus out of it.
  'dez.controller/goToTab' (target: { step: 1 | -1 } | { index: number } | { id: string }): void {
    if ('step' in target) sbp('dez.model/tabs/cycle', target.step)
    else if ('index' in target) sbp('dez.model/tabs/switchToIndex', target.index)
    else sbp('dez.model/tabs/switch', target.id)
    sbp('dez.editor/focus', { keepTextFieldFocus: true })
  },

  // The mask of the bottom bar. Turns incognito on in the tab when its rule
  // allows it (`canTurnOnIncognito`), with no prompt: the tab has sent
  // nothing yet, and a new tab is never incognito. Else a notice with one
  // OK button tells why the click changes nothing: incognito never goes
  // off, and it goes on only before the first message of a tab.
  async 'dez.controller/turnOnIncognito' (tabId: string): Promise<void> {
    if (sbp('dez.model/tabs/turnOnIncognito', tabId)) return
    if (!sbp('dez.model/tab', tabId)) return
    const on = sbp('dez.model/tabs/incognito', tabId) as boolean
    await sbp('dez.ui/confirm', { message: on ? INCOGNITO_STAYS_ON : INCOGNITO_TOO_LATE, confirmLabel: 'OK', cancelLabel: null })
  },

  // A close ends the reply of the tab and its jobs (`endJobs`): no later
  // reply of the tab could take their results, so the record of its open
  // jobs goes too. The last tab does not close (`dez.model/tabs/close`), so
  // it keeps its jobs. The close of an empty tab deletes its conversation,
  // and so its work folder too.
  //
  // The Close Tab key and its menu item pass `panelFirst`: while a panel
  // of Dez covers the tab (the confirm prompt, the request dialog of a
  // job, Settings, History, Help, the image zoom), they close the top one,
  // as Escape does, and no tab. The user would not see the tab go, and its
  // reply would stop. The × and the middle click of a tab close that tab:
  // the image zoom covers only the conversation view, so a click on the tab
  // bar is for the tab. The expanded view of an app is no panel.
  //
  // The tab is saved before it closes: the editor saves only after a pause
  // of the typing, and a save that waits finds no tab after the close. Else
  // the newest text would be only in the closed copy (`closedTabs`), which a
  // quit, or an open of the conversation from History, throws away. The
  // reply stops first, so that the save holds its end, and its jobs end
  // only when the tab goes: a save that failed asks whether to close the
  // tab anyway, and "Keep Open" keeps the tab with its jobs.
  //
  // Another close can run during the save and the question, and leave this
  // tab as the last one, which stays open. So the tab is checked again after
  // them and closes in the same tick, and its jobs end only after the
  // close, as in `deleteConversation`: a stop of a tab that is gone saves
  // nothing, and the save above holds its text.
  async 'dez.controller/closeTab' (tabId: string, { panelFirst = false }: { panelFirst?: boolean } = {}): Promise<void> {
    if (panelFirst && (sbp('dez.ui/closeTopPanel') as boolean)) return
    await sbp('dez.stream/stop', tabId)
    const tab = sbp('dez.model/tab', tabId) as Tab | null
    if (!tab || !tabCloses(tabId)) return
    if (!(await sbp('dez.model/tabs/save', tabId) as boolean) && !(await sbp('dez.ui/confirm', { message: unsavedCloseQuestion(tab.title), confirmLabel: 'Close Tab', cancelLabel: 'Keep Open' }) as boolean | null)) return
    if (!tabCloses(tabId)) return
    const deleted: string | null = sbp('dez.model/tabs/close', tabId)
    await sbp('dez.stream/stop', tabId, { endJobs: true })
    sbp('dez.model/openJobs/set', tab.conversationId, { jobs: [], mediaReply: null })
    // A save of a tab that is gone writes nothing, so the toast of a save
    // that failed would stay. An older app state can hold two tabs of one
    // conversation: the other one still saves. The check of the open tabs
    // copies every tab, so it runs only when there is a toast.
    if (saveErrorTexts.has(tab.conversationId) && !(sbp('dez.model/tabs/list') as Tab[]).some((open) => open.conversationId === tab.conversationId)) forgetSaveError(tab.conversationId)
    if (deleted) await deleteWorkFolder(deleted)
  },

  // Deletes a saved conversation (History, and Delete… of the tab menu),
  // its work folder, the record of its open jobs, and the error toast of a
  // save of it that failed, and closes its tabs. The reply and the jobs of
  // each tab that goes end too. The stop comes after the delete, so that a
  // delete that failed keeps the reply; a stop of a tab that is gone saves
  // nothing. The work folder goes after the stop, so that no late write of
  // a job makes it again. A delete that failed keeps the tabs, their jobs,
  // the work folder, and the save error toast, and shows a sticky error
  // toast. Gives whether the conversation is gone, so that History keeps
  // the row of a conversation that is still there.
  //
  // With `confirmTitle` (the tab menu), it first asks the user, and names
  // the conversation by that title: a menu item acts at once, and the
  // delete cannot be undone. History asks in its own row.
  async 'dez.controller/deleteConversation' (id: string, { confirmTitle }: { confirmTitle?: string } = {}): Promise<boolean> {
    if (confirmTitle !== undefined && !(await sbp('dez.ui/confirm', { message: deleteQuestion(confirmTitle), confirmLabel: 'Delete', cancelLabel: 'Cancel' }) as boolean | null)) return false
    const tabIds = (sbp('dez.model/tabs/list') as Tab[]).filter((tab) => tab.conversationId === id).map((tab) => tab.id)
    try {
      await sbp('dez.model/tabs/deleteConversation', id)
    } catch (error) {
      console.error('Failed to delete the conversation:', error)
      const file = await shownConversationFile(id)
      const fix = file === null ? 'Fix that, and try again.' : `Fix that, and try again, or delete the file by hand: it is at ${file}.`
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not delete the conversation',
        message: errorText(`The system did not let Dez delete the file of the conversation, so the conversation is still there. The details tell why (for example, Dez has no permission to change the folder of the conversations). ${fix}`, rawErrorText(error)),
        variant: 'error',
      })
      return false
    }
    for (const tabId of tabIds) {
      if (!sbp('dez.model/tab', tabId)) await sbp('dez.stream/stop', tabId, { endJobs: true })
    }
    sbp('dez.model/openJobs/set', id, { jobs: [], mediaReply: null })
    forgetSaveError(id)
    await deleteWorkFolder(id)
    return true
  },

  // Reveal in File Manager of the tab menu: shows the file of the
  // conversation of the tab in the file manager of the system. The tab is
  // saved first: a new conversation has its file only after its first
  // save, and the editor saves only after a pause of the typing. A save
  // that failed shows its own toast (`onConversationSave`), and the file of
  // an earlier save can still be there, so the reveal goes on. A tab with
  // no text has no file. The menu does not await this, so a failure to
  // read the path shows its own toast; a failed reveal shows the toast of
  // `revealInFileManager`.
  async 'dez.controller/revealConversation' (tabId: string): Promise<void> {
    const conversation = sbp('dez.model/tabs/conversationInfo', tabId) as ConversationInfo | null
    if (!conversation) return
    await sbp('dez.model/tabs/save', tabId)
    let path: string
    try {
      path = await sbp('dez.persistence/conversationFilePath', conversation.id) as string
    } catch (error) {
      console.error('Failed to read the path of the conversation file:', error)
      // The Dez folder is always ~/.config/dez (`base_dir`, persistence.rs),
      // so the text can name the folder that holds the file.
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not show the file',
        message: errorText(`Dez could not read the path of the file of the conversation, so it cannot show the file. Find it by hand in the folder ~/.config/dez/conversations. ${REPORT_ADVICE}`, rawErrorText(error)),
        variant: 'error',
      })
      return
    }
    await sbp('dez.controller/revealInFileManager', path)
  },

  // Saves the conversation to a Markdown file that the user picks in the
  // native save dialog.
  async 'dez.controller/saveConversationAs' (tabId: string): Promise<void> {
    if (saveDialogOpen) return
    const data = sbp('dez.model/tabs/conversationData', tabId) as ConversationData | null
    if (!data) {
      sbp('dez.ui/toast', 'app-global', {
        message: 'There is nothing to save in this conversation yet.',
        duration: 4000,
      })
      return
    }

    saveDialogOpen = true
    try {
      const path = await sbp('dez.native/showSaveDialog', {
        defaultPath: `${safeFileName(data.title, 'Conversation')}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      }).catch((error: unknown) => {
        throw new ExplainedError('The system did not open the save dialog. The details tell why. Fix that, and try again.', rawErrorText(error), { cause: error })
      }) as string | null
      if (!path) return
      // A response can stream into the tab while the dialog is open. Save
      // what the tab holds now, or the first copy if the tab is gone.
      const latest = sbp('dez.model/tabs/conversationData', tabId) as ConversationData | null
      await sbp('dez.persistence/exportConversation', latest ?? data, path)
      // A click on the toast shows the saved file in the file manager.
      sbp('dez.ui/toast', 'app-global', {
        title: 'Conversation saved',
        message: path,
        variant: 'success',
        duration: 5000,
        sbpInvocation: ['dez.controller/revealInFileManager', path],
      })
    } catch (error) {
      console.error('Failed to save the conversation as Markdown:', error)
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not save the conversation',
        message: error instanceof ExplainedError
          ? error.message
          : errorText('The system did not let Dez write the file. The details tell why (for example, Dez has no permission to write to that folder). Fix that, or pick another folder, and try again.', rawErrorText(error)),
        variant: 'error',
      })
    } finally {
      saveDialogOpen = false
    }
  },
})
