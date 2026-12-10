import sbp from '@sbp/sbp'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { Tab } from '../model/chat/types'
import type { ConversationJobs, StoredJob } from '../model/persistence/types'
// Side-effect imports: register the dez.model/* selectors and the selectors
// under test.
import '../model/state/index'
import { startSaveErrorToasts, stopSaveErrorToasts } from './tabs'

// The tab workflows of controller/tabs.ts: the delete of a conversation
// (from History, and Delete… of the tab menu) and the close of an empty
// tab, each with the work folder of the conversation; Reveal in File
// Manager of the tab menu; Close Tab (a panel first, and the save before
// the close); and the error toasts of the conversation saves. The rules of
// the tabs themselves have their own tests (model/state/index.test.ts).

// What the stubs saw, in order: the stop of the reply of a tab (and of its
// jobs), the write and the delete of a conversation file, the delete of a
// folder, the close of a panel, and the file that the file manager showed.
let events: string[] = []
let deleteConversation: (id: string) => Promise<void>
let saveConversation: () => Promise<void>
let conversationFilePath: (id: string) => Promise<string>
let toasts: { area: string, title?: string, message: string, variant?: string, duration?: number, group?: string }[] = []
// The shows and the closes of the toasts that have a group, in order.
let toastGroups: string[] = []
// Whether a panel of Dez (or the image zoom) is open over the tab.
let panelOpen = false
// The questions of the confirm prompt, and the answer that each gets.
let questions: string[] = []
let confirmed = false
let consoleError: MockInstance<typeof console.error>

sbp('sbp/selectors/register', {
  async 'dez.persistence/saveAppState' (): Promise<void> {},
  async 'dez.persistence/saveConversation' ({ id }: { id: string }): Promise<void> {
    await saveConversation()
    events.push(`save ${id}`)
  },
  async 'dez.persistence/deleteConversation' (id: string): Promise<void> {
    await deleteConversation(id)
    events.push(`file ${id}`)
  },
  async 'dez.stream/stop' (tabId: string, { endJobs = false }: { endJobs?: boolean } = {}): Promise<void> {
    events.push(endJobs ? `stop ${tabId} and its jobs` : `stop ${tabId}`)
  },
  async 'dez.native/deleteAppFile' (path: string, root: string, { folder }: { folder: boolean }): Promise<void> {
    events.push(`${folder ? 'folder' : 'file'} ${root}:${path}`)
  },
  'dez.ui/toast' (area: string, toast: { title?: string, message: string, variant?: string, duration?: number, group?: string }): void {
    toasts.push({ area, ...toast })
    if (toast.group) toastGroups.push(`show ${area} ${toast.group}`)
  },
  'dez.ui/closeToasts' (area: string, group: string): void {
    toastGroups.push(`close ${area} ${group}`)
  },
  'dez.ui/closeTopPanel' (): boolean {
    if (!panelOpen) return false
    panelOpen = false
    events.push('close panel')
    return true
  },
  async 'dez.ui/confirm' ({ message }: { message: string }): Promise<boolean> {
    questions.push(message)
    return confirmed
  },
  async 'dez.persistence/conversationFilePath' (id: string): Promise<string> {
    return conversationFilePath(id)
  },
  'dez.controller/displayPath' (path: string): string {
    return path.replace(/^\/home\/ann\//, '~/')
  },
  async 'dez.controller/revealInFileManager' (path: string): Promise<void> {
    events.push(`reveal ${path}`)
  },
})

function activeTab(): Tab {
  return sbp('dez.model/tab', sbp('dez.model/tabs/activeId')) as Tab
}

// A new tab, with `text` as its conversation when it is given.
function newTab(text = ''): Tab {
  const tab = sbp('dez.model/tabs/create') as Tab
  if (text) sbp('dez.model/tabs/replaceSections', tab.id, [{ id: 'u1', role: 'user', content: [{ kind: 'text', text }] }])
  return tab
}

beforeEach(() => {
  setActivePinia(createPinia())
  events = []
  toasts = []
  toastGroups = []
  deleteConversation = async () => {}
  saveConversation = async () => {}
  conversationFilePath = async (id) => `/home/ann/.config/dez/conversations/${id}.md`
  panelOpen = false
  questions = []
  confirmed = false
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('dez.controller/deleteConversation', () => {
  it('deletes the file, stops the replies of its tabs, then deletes the work folder of the conversation', async () => {
    const first = activeTab()
    const tab = newTab('Some notes.')

    expect(await sbp('dez.controller/deleteConversation', tab.conversationId)).toBe(true)

    expect(events).toStrictEqual([`file ${tab.conversationId}`, `stop ${tab.id} and its jobs`, `folder app:work/${tab.conversationId}`])
    expect(activeTab().id).toBe(first.id)
  })

  it('keeps the tabs and the work folder, and shows a sticky error toast, when the file could not go', async () => {
    const tab = newTab('Some notes.')
    const error = new Error('Delete error: Permission denied (os error 13)')
    deleteConversation = async () => {
      throw error
    }

    expect(await sbp('dez.controller/deleteConversation', tab.conversationId)).toBe(false)

    expect(events).toStrictEqual([])
    expect(activeTab().id).toBe(tab.id)
    expect(consoleError).toHaveBeenCalledWith('Failed to delete the conversation:', error)
    expect(toasts).toStrictEqual([{
      area: 'app-global',
      title: 'Could not delete the conversation',
      message: `The system did not let Dez delete the file of the conversation, so the conversation is still there. The details tell why (for example, Dez has no permission to change the folder of the conversations). Fix that, and try again, or delete the file by hand: it is at ~/.config/dez/conversations/${tab.conversationId}.md.\n\nDetails: Delete error: Permission denied (os error 13)`,
      variant: 'error',
    }])
  })

  it('deletes no folder for an id that can name none', async () => {
    await sbp('dez.controller/deleteConversation', '../apps')

    expect(events).toStrictEqual(['file ../apps'])
  })

  it('asks first for Delete… of the tab menu, and keeps the conversation on Cancel', async () => {
    const first = activeTab()
    const tab = newTab('Some notes.')

    expect(await sbp('dez.controller/deleteConversation', tab.conversationId, { confirmTitle: 'Some notes.' })).toBe(false)

    expect(questions).toStrictEqual([expect.stringContaining('"Some notes."')])
    expect(events).toStrictEqual([])
    expect(activeTab().id).toBe(tab.id)

    confirmed = true
    expect(await sbp('dez.controller/deleteConversation', tab.conversationId, { confirmTitle: 'Some notes.' })).toBe(true)

    expect(questions).toHaveLength(2)
    expect(events).toStrictEqual([`file ${tab.conversationId}`, `stop ${tab.id} and its jobs`, `folder app:work/${tab.conversationId}`])
    expect(activeTab().id).toBe(first.id)
  })
})

describe('dez.controller/revealConversation', () => {
  it('saves the tab, then shows the file of its conversation', async () => {
    const tab = newTab('Some notes.')

    await sbp('dez.controller/revealConversation', tab.id)

    expect(events).toStrictEqual([`save ${tab.conversationId}`, `reveal /home/ann/.config/dez/conversations/${tab.conversationId}.md`])
  })

  it('shows the file of an earlier save when the save fails', async () => {
    const tab = newTab('Some notes.')
    saveConversation = async () => {
      throw new Error('No space left on device (os error 28)')
    }

    await sbp('dez.controller/revealConversation', tab.id)

    expect(events).toStrictEqual([`reveal /home/ann/.config/dez/conversations/${tab.conversationId}.md`])
  })

  it('shows nothing for a tab with no text, which has no file', async () => {
    await sbp('dez.controller/revealConversation', newTab().id)

    expect(events).toStrictEqual([])
  })

  it('shows a sticky error toast, and no file, when the path of the file cannot be read', async () => {
    const tab = newTab('Some notes.')
    const error = new Error('IPC call failed')
    conversationFilePath = async () => {
      throw error
    }

    await sbp('dez.controller/revealConversation', tab.id)

    expect(events).toStrictEqual([`save ${tab.conversationId}`])
    expect(consoleError).toHaveBeenCalledWith('Failed to read the path of the conversation file:', error)
    expect(toasts).toStrictEqual([{
      area: 'app-global',
      title: 'Could not show the file',
      message: 'Dez could not read the path of the file of the conversation, so it cannot show the file. Find it by hand in the folder ~/.config/dez/conversations. If the error stays, report it at Help › Dez on GitHub.\n\nDetails: IPC call failed',
      variant: 'error',
    }])
  })
})

describe('dez.controller/closeTab', () => {
  it('deletes the work folder with the file of an empty tab', async () => {
    const tab = newTab()

    await sbp('dez.controller/closeTab', tab.id)
    await vi.waitFor(() => expect(events).toContain(`file ${tab.conversationId}`))

    expect(events).toContain(`folder app:work/${tab.conversationId}`)
  })

  it('saves a tab with text while it is open, and keeps its work folder, which the user can open again', async () => {
    const tab = newTab('Some notes.')

    await sbp('dez.controller/closeTab', tab.id)

    expect(events).toStrictEqual([`stop ${tab.id}`, `save ${tab.conversationId}`, `stop ${tab.id} and its jobs`])
    expect(questions).toStrictEqual([])
  })

  it('asks before it closes a tab whose save failed, and keeps the tab and its jobs on Keep Open', async () => {
    const first = activeTab()
    const tab = newTab('Some notes.')
    saveConversation = async () => {
      throw new Error('No space left on device (os error 28)')
    }

    await sbp('dez.controller/closeTab', tab.id)

    expect(questions).toStrictEqual([expect.stringContaining('"Some notes."')])
    expect(events).toStrictEqual([`stop ${tab.id}`])
    expect(activeTab().id).toBe(tab.id)

    confirmed = true
    await sbp('dez.controller/closeTab', tab.id)

    expect(questions).toHaveLength(2)
    expect(events).toStrictEqual([`stop ${tab.id}`, `stop ${tab.id}`, `stop ${tab.id} and its jobs`])
    expect(activeTab().id).toBe(first.id)
  })

  it('keeps the work folder of the last tab, which does not close', async () => {
    const tab = activeTab()

    await sbp('dez.controller/closeTab', tab.id)

    expect(events).toStrictEqual([`stop ${tab.id}`])
  })

  it('closes the top panel and no tab when the key or the menu closes a tab under a panel', async () => {
    const first = activeTab()
    const tab = newTab('Some notes.')
    panelOpen = true

    await sbp('dez.controller/closeTab', tab.id, { panelFirst: true })

    expect(events).toStrictEqual(['close panel'])
    expect(activeTab().id).toBe(tab.id)

    await sbp('dez.controller/closeTab', tab.id, { panelFirst: true })

    expect(events).toStrictEqual(['close panel', `stop ${tab.id}`, `save ${tab.conversationId}`, `stop ${tab.id} and its jobs`])
    expect(activeTab().id).toBe(first.id)
  })

  it('closes the tab of a click on its × also while the image zoom is open', async () => {
    const first = activeTab()
    const tab = newTab('Some notes.')
    panelOpen = true

    await sbp('dez.controller/closeTab', tab.id)

    expect(events).toStrictEqual([`stop ${tab.id}`, `save ${tab.conversationId}`, `stop ${tab.id} and its jobs`])
    expect(activeTab().id).toBe(first.id)
    expect(panelOpen).toBe(true)
  })

  it('ends the jobs of only the tab that goes when the last two tabs close at once', async () => {
    const first = activeTab()
    sbp('dez.model/tabs/replaceSections', first.id, [{ id: 'u1', role: 'user', content: [{ kind: 'text', text: 'First notes.' }] }])
    const second = newTab('Second notes.')
    const job: StoredJob = { id: 'j-aaaa', number: 1, tool: 'model_invoke', label: '', inputs: [], hidesAssets: true, timeoutMs: 60_000 }
    for (const tab of [first, second]) sbp('dez.model/openJobs/set', tab.conversationId, { jobs: [job] })

    await Promise.all([first, second].map((tab) => sbp('dez.controller/closeTab', tab.id)))

    const openIds = sbp('dez.model/tabs/ids') as string[]
    expect(openIds).toHaveLength(1)
    const [open, gone] = openIds[0] === first.id ? [first, second] : [second, first]
    expect(events.filter((event) => event.endsWith('and its jobs'))).toStrictEqual([`stop ${gone.id} and its jobs`])
    expect(sbp('dez.model/openJobs/get', gone.conversationId)).toBeNull()
    expect((sbp('dez.model/openJobs/get', open.conversationId) as ConversationJobs | null)?.jobs?.map(({ id }) => id)).toStrictEqual(['j-aaaa'])
  })
})

// A save that fails tells it to the user, with no word more at each later
// save that fails the same way, until a save of the conversation works.
describe('the error toasts of the conversation saves', () => {
  function failSaves(text: string): void {
    saveConversation = async () => {
      throw new Error(text)
    }
  }

  beforeEach(() => {
    startSaveErrorToasts()
  })

  afterEach(() => {
    stopSaveErrorToasts()
  })

  it('shows one sticky toast while the saves fail the same way, and closes it after a save that works', async () => {
    const tab = newTab('Some notes.')
    const group = `app-global conversation-save:${tab.conversationId}`
    failSaves('No space left on device (os error 28)')

    await sbp('dez.model/tabs/save', tab.id)
    await sbp('dez.model/tabs/save', tab.id)

    expect(toasts).toStrictEqual([{
      area: 'app-global',
      title: 'Could not save the conversation',
      message: expect.stringContaining('"Some notes."'),
      variant: 'error',
      group: `conversation-save:${tab.conversationId}`,
    }])
    expect(toasts[0].message.endsWith('\n\nDetails: No space left on device (os error 28)')).toBe(true)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`])

    saveConversation = async () => {}
    await sbp('dez.model/tabs/save', tab.id)
    await sbp('dez.model/tabs/save', tab.id)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`])

    failSaves('No space left on device (os error 28)')
    await sbp('dez.model/tabs/save', tab.id)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`, `close ${group}`, `show ${group}`])
  })

  it('replaces the toast when a save fails in a new way', async () => {
    const tab = newTab('Some notes.')
    const group = `app-global conversation-save:${tab.conversationId}`
    failSaves('No space left on device (os error 28)')
    await sbp('dez.model/tabs/save', tab.id)
    failSaves('Permission denied (os error 13)')
    await sbp('dez.model/tabs/save', tab.id)

    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`, `show ${group}`])
    expect(toasts.at(-1)?.message.endsWith('\n\nDetails: Permission denied (os error 13)')).toBe(true)
  })

  it('keeps the toast of each conversation apart', async () => {
    const first = newTab('First notes.')
    const second = newTab('Second notes.')
    failSaves('No space left on device (os error 28)')
    await sbp('dez.model/tabs/save', first.id)
    await sbp('dez.model/tabs/save', second.id)
    toastGroups = []

    saveConversation = async () => {}
    await sbp('dez.model/tabs/save', first.id)

    expect(toasts.map((toast) => toast.group)).toStrictEqual([`conversation-save:${first.conversationId}`, `conversation-save:${second.conversationId}`])
    expect(toastGroups).toStrictEqual([`close app-global conversation-save:${first.conversationId}`])
  })

  it('closes the toast when the conversation is deleted, as no save of it runs again', async () => {
    const tab = newTab('Some notes.')
    const group = `app-global conversation-save:${tab.conversationId}`
    failSaves('No space left on device (os error 28)')
    await sbp('dez.model/tabs/save', tab.id)

    expect(await sbp('dez.controller/deleteConversation', tab.conversationId)).toBe(true)

    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`])
  })

  it('keeps the toast on Keep Open, and closes it when the user closes the tab anyway', async () => {
    const tab = newTab('Some notes.')
    const group = `app-global conversation-save:${tab.conversationId}`
    failSaves('No space left on device (os error 28)')

    await sbp('dez.controller/closeTab', tab.id)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`])

    confirmed = true
    await sbp('dez.controller/closeTab', tab.id)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`])

    // Dez forgot the toast: a save of the reopened tab that fails the same
    // way shows it again.
    sbp('dez.model/tabs/reopenClosed')
    await sbp('dez.model/tabs/save', activeTab().id)
    expect(toastGroups).toStrictEqual([`close ${group}`, `show ${group}`, `close ${group}`, `close ${group}`, `show ${group}`])
  })
})
