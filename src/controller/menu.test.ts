import sbp from '@sbp/sbp'
import '@sbp/okturtles.eventqueue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuItemOptions, PredefinedMenuItemOptions } from '@tauri-apps/api/menu'
import type { AssetExport } from '../model/chat/assetExport'
import type { ConversationInfo } from '../model/state'
// Side-effect import: registers the selectors under test.
import './menu'

// One item of a menu: a plain item, or a predefined one (a separator).
type MenuEntry = Partial<MenuItemOptions & PredefinedMenuItemOptions>

// The native menus that the code made, in order, with what was done to them.
const native = vi.hoisted(() => ({
  tauri: true,
  menus: [] as Array<{ items: MenuEntry[], popups: number, closed: boolean }>,
}))

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => native.tauri }))
vi.mock('@tauri-apps/api/menu', () => {
  class Menu {
    private readonly record: (typeof native.menus)[number]

    private constructor (items: MenuEntry[]) {
      this.record = { items, popups: 0, closed: false }
      native.menus.push(this.record)
    }

    static async new ({ items }: { items: MenuEntry[] }): Promise<Menu> {
      return new Menu(items)
    }

    async popup (): Promise<void> {
      this.record.popups++
    }

    async close (): Promise<void> {
      this.record.closed = true
    }
  }
  return { Menu, MenuItem: class {}, Submenu: class {} }
})

// The files that the menu items revealed, the assets that they exported,
// and the tab menu's calls. The stubs stand for the selectors of
// `controller/utils.ts`, `controller/exportAsset.ts`, and
// `controller/tabs.ts`, so no file manager, dialog, or prompt opens.
const revealed: string[] = []
const exported: AssetExport[] = []
const tabCalls: string[] = []
// The conversation of each tab with text (`dez.model/tabs/conversationInfo`).
const conversations = new Map<string, ConversationInfo>()
sbp('sbp/selectors/register', {
  'dez.controller/revealInFileManager' (path: string): void {
    revealed.push(path)
  },
  'dez.controller/exportAsset' (asset: AssetExport): void {
    exported.push(asset)
  },
  'dez.model/tabs/conversationInfo' (tabId: string): ConversationInfo | null {
    return conversations.get(tabId) ?? null
  },
  'dez.controller/revealConversation' (tabId: string): void {
    tabCalls.push(`reveal ${tabId}`)
  },
  'dez.controller/openAppFolder' ({ conversation }: { conversation?: string }): void {
    tabCalls.push(`open the work folder of ${conversation}`)
  },
  'dez.controller/deleteConversation' (id: string, { confirmTitle }: { confirmTitle?: string }): void {
    tabCalls.push(`delete ${id}, asking of "${confirmTitle}"`)
  },
})

const IMAGE = '/home/ann/.config/dez/assets/images/a.png'
const IMAGE_EXPORT: AssetExport = { id: 'a', kind: 'image', source: { kind: 'file', path: IMAGE, linked: false } }

describe('dez.controller/menu/popupAsset', () => {
  beforeEach(() => {
    native.tauri = true
    native.menus.length = 0
    revealed.length = 0
    exported.length = 0
  })

  it('pops up an item that reveals the file of the asset, and one that exports the asset', async () => {
    await sbp('dez.controller/menu/popupAsset', { file: IMAGE, export: IMAGE_EXPORT })

    expect(native.menus).toHaveLength(1)
    const [menu] = native.menus
    expect(menu.popups).toBe(1)
    expect(menu.items.map(({ text, enabled }) => ({ text, enabled: enabled ?? true }))).toEqual([
      { text: 'Reveal in File Manager', enabled: true },
      { text: 'Export…', enabled: true },
    ])

    menu.items[0].action?.('reveal')
    expect(revealed).toEqual([IMAGE])
    expect(exported).toEqual([])
    menu.items[1].action?.('export')
    expect(exported).toEqual([IMAGE_EXPORT])
  })

  it('exports a clip that plays from its URL, which has no file to reveal', async () => {
    const clip: AssetExport = { id: 'b', kind: 'video', source: { kind: 'url', url: 'https://cdn.example/v.mp4', type: 'video/mp4' } }
    await sbp('dez.controller/menu/popupAsset', { file: null, export: clip })

    const [menu] = native.menus
    expect(menu.items.map(({ text, enabled }) => ({ text, enabled: enabled ?? true }))).toEqual([
      { text: 'Reveal in File Manager', enabled: false },
      { text: 'Export…', enabled: true },
    ])
    menu.items[1].action?.('export')
    expect(exported).toEqual([clip])
  })

  it('disables both items for an asset whose bytes are gone', async () => {
    await sbp('dez.controller/menu/popupAsset', { file: null, export: null })

    const [menu] = native.menus
    expect(menu.popups).toBe(1)
    expect(menu.items.map(({ text, enabled }) => ({ text, enabled }))).toEqual([
      { text: 'Reveal in File Manager', enabled: false },
      { text: 'Export…', enabled: false },
    ])
  })

  it('has no Export item for a menu with no export (an app)', async () => {
    await sbp('dez.controller/menu/popupAsset', { file: '/home/ann/.config/dez/apps/clock' })

    expect(native.menus[0].items.map(({ text }) => text)).toEqual(['Reveal in File Manager'])
  })

  it('closes the menu of the popup before, and each item reveals the file of its own popup', async () => {
    await sbp('dez.controller/menu/popupAsset', { file: '/files/first.wav', export: null })
    expect(native.menus.map(({ closed }) => closed)).toEqual([false])

    await sbp('dez.controller/menu/popupAsset', { file: '/files/second.webm', export: null })
    expect(native.menus.map(({ closed }) => closed)).toEqual([true, false])

    native.menus[1].items[0].action?.('reveal')
    expect(revealed).toEqual(['/files/second.webm'])
  })

  it('shows no menu outside the desktop app', async () => {
    native.tauri = false
    await sbp('dez.controller/menu/popupAsset', { file: '/files/first.wav', export: null })
    expect(native.menus).toEqual([])
  })
})

describe('dez.controller/menu/popupTab', () => {
  beforeEach(() => {
    native.tauri = true
    native.menus.length = 0
    tabCalls.length = 0
    conversations.clear()
  })

  function itemTexts (): Array<{ text: string | undefined, enabled: boolean }> {
    return native.menus[0].items.map(({ text, item, enabled }) => ({ text: item === 'Separator' ? '—' : text, enabled: enabled ?? true }))
  }

  it('reveals the file of the tab, opens its work folder, and deletes its conversation after a question', async () => {
    conversations.set('tab-2', { id: 'c-2', title: 'Trip notes' })

    await sbp('dez.controller/menu/popupTab', 'tab-2')

    expect(native.menus[0].popups).toBe(1)
    expect(itemTexts()).toEqual([
      { text: 'Reveal in File Manager', enabled: true },
      { text: 'Open Work Folder', enabled: true },
      { text: '—', enabled: true },
      { text: 'Delete…', enabled: true },
    ])
    native.menus[0].items[0].action?.('reveal')
    native.menus[0].items[1].action?.('open')
    native.menus[0].items[3].action?.('delete')
    expect(tabCalls).toEqual(['reveal tab-2', 'open the work folder of c-2', 'delete c-2, asking of "Trip notes"'])
  })

  it('disables every item for a tab with no text, which has no file', async () => {
    await sbp('dez.controller/menu/popupTab', 'tab-1')

    expect(itemTexts()).toEqual([
      { text: 'Reveal in File Manager', enabled: false },
      { text: 'Open Work Folder', enabled: false },
      { text: '—', enabled: true },
      { text: 'Delete…', enabled: false },
    ])
  })

  it('disables Open Work Folder for a conversation id that can name no folder', async () => {
    // Only a hand edit of app_state.json gives a tab such an id.
    conversations.set('tab-3', { id: 'c 3', title: 'Odd id' })

    await sbp('dez.controller/menu/popupTab', 'tab-3')

    expect(itemTexts()).toEqual([
      { text: 'Reveal in File Manager', enabled: true },
      { text: 'Open Work Folder', enabled: false },
      { text: '—', enabled: true },
      { text: 'Delete…', enabled: true },
    ])
  })

  it('closes the asset menu of the popup before', async () => {
    await sbp('dez.controller/menu/popupAsset', { file: '/files/first.wav', export: null })
    await sbp('dez.controller/menu/popupTab', 'tab-1')

    expect(native.menus.map(({ closed }) => closed)).toEqual([true, false])
  })

  it('shows no menu outside the desktop app', async () => {
    native.tauri = false
    await sbp('dez.controller/menu/popupTab', 'tab-1')
    expect(native.menus).toEqual([])
  })
})
