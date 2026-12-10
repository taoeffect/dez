import sbp from '@sbp/sbp'
import { watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { Image } from '@tauri-apps/api/image'
import { Menu, MenuItem, Submenu, type MenuItemOptions, type PredefinedMenuItemOptions } from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { AssetExport } from '../model/chat/assetExport'
import type { ConversationInfo } from '../model/state'
import { currentShortcutPlatform, findShortcut, shortcutAccelerator, type Shortcut, type ShortcutId } from '../model/shortcuts'
import { conversationWorkFolder } from '../model/tools/conversationWork'
import { isMacPlatform } from '../utils/platform'
import { DEZ_REPO_URL } from '../utils/dezLinks'
import dezIconUrl from '../../src-tauri/icons/128x128.png'

const SEPARATOR: PredefinedMenuItemOptions = { item: 'Separator' }
// The item of the asset menu and of the tab menu that shows a file.
const REVEAL_ITEM = 'Reveal in File Manager'

// The GTK About dialog (muda) shows a "missing image" icon unless the About
// metadata has an icon. Tauri decodes PNG bytes only with its `image-png`
// Cargo feature, which Dez does not enable, so the webview decodes the
// bundle icon and passes raw RGBA. 128 px is the usual GTK About logo size.
async function loadAboutIcon (): Promise<Image> {
  const img = document.createElement('img')
  img.src = dezIconUrl
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No 2D canvas context')
  context.drawImage(img, 0, 0)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  // Tauri IPC sends a `Uint8Array` as bytes, but not a `Uint8ClampedArray`.
  return Image.new(new Uint8Array(data.buffer), canvas.width, canvas.height)
}

// The menu items of the editable shortcuts, with the accelerator that each
// one has now, so that a key change can update them.
const shortcutMenuItems = new Map<ShortcutId, { item: MenuItem, accelerator: string | null }>()

// Set while a row of Settings › Shortcuts records a key. On Linux GTK takes
// a menu accelerator before the page sees the key, so every shortcut item
// then has no accelerator, and the recorder gets Ctrl+W instead of the menu
// closing the tab.
let acceleratorsSuspended = false

// The menu accelerator of the key that action `id` has now. The create path
// and the update path both use it, so they always agree.
function menuAccelerator (shortcuts: readonly Shortcut[], id: ShortcutId): string | null {
  return shortcutAccelerator(findShortcut(shortcuts, id).key, currentShortcutPlatform)
}

// A menu item that runs an editable shortcut, with the shortcut's key as its
// accelerator. A key that a menu cannot take gets none (see
// `shortcutAccelerator`): bare Esc, for example, stops the stream on the
// page, but on Linux GTK would take it before the page, so Esc could no
// longer close find, the dropdowns or the modals.
async function shortcutMenuItem (shortcuts: readonly Shortcut[], id: ShortcutId, options: Omit<MenuItemOptions, 'accelerator'>): Promise<MenuItem> {
  const accelerator = menuAccelerator(shortcuts, id)
  const item = await MenuItem.new(accelerator ? { ...options, accelerator } : options)
  shortcutMenuItems.set(id, { item, accelerator })
  return item
}

// Gives each shortcut menu item the accelerator of its action's current key.
// It runs in an event queue, so that updates apply in order. A failed set
// can leave the old key on the item (muda checks the new key before it
// removes the old one), so the item then gets no accelerator; the page
// handlers still run the action with the new key.
async function updateAccelerators (): Promise<void> {
  const shortcuts = sbp('dez.model/settings/shortcuts') as readonly Shortcut[]
  for (const [id, entry] of shortcutMenuItems) {
    const accelerator = acceleratorsSuspended ? null : menuAccelerator(shortcuts, id)
    if (accelerator === entry.accelerator) continue
    try {
      await entry.item.setAccelerator(accelerator)
      entry.accelerator = accelerator
    } catch (error) {
      console.error(`Failed to set the menu accelerator ${accelerator} of the "${id}" shortcut:`, error)
      await entry.item.setAccelerator(null).catch((clearError: unknown) => {
        console.error(`Failed to clear the menu accelerator of the "${id}" shortcut:`, clearError)
      })
      entry.accelerator = null
    }
  }
}

let menuInstalled = false

// The menu of the last context popup (`popupContextMenu`). Tauri keeps a
// menu in its resource table until `close()`, but a menu cannot close right
// after its `popup()`: on GTK `popup` returns at once and the menu shows
// after; on macOS it returns when the menu closes. So each popup closes the
// menu of the popup before, and at most one context menu is kept.
let lastContextMenu: Menu | null = null

// Pops up a context menu of `items` at the pointer. The popups take turns
// in one queue, so that each one closes the menu of the one before
// (`lastContextMenu`). `name` names the menu in the log of a failure.
function popupContextMenu (name: string, items: Array<MenuItemOptions | PredefinedMenuItemOptions>): Promise<void> {
  return sbp('okTurtles.eventQueue/queueEvent', 'dez.controller/menu/context', async () => {
    const previous = lastContextMenu
    lastContextMenu = null
    await previous?.close().catch((error: unknown) => console.error('Failed to close the last context menu:', error))
    try {
      const menu = await Menu.new({ items })
      lastContextMenu = menu
      await menu.popup()
    } catch (error) {
      console.error(`Failed to show the ${name} menu:`, error)
    }
  })
}

export default sbp('sbp/selectors/register', {
  // The native menubar, with an item for every app shortcut. Each item calls
  // the same selector as its key handler (`useKeyboardShortcuts.ts` or an
  // editor keymap through `dez.editor/runKeyBinding`), so a key does the
  // same thing whichever path gets it: on Linux a menu accelerator takes the
  // key before the page sees it; on macOS the page sees it first and the
  // menu gets only keys that the page did not handle (not yet tested on a
  // Mac). The keys are the current keys of `dez.model/settings/shortcuts`,
  // and the accelerators follow a key change; Settings › Shortcuts lists
  // every action of the registry (`src/model/shortcuts.ts`) by itself.
  //
  // Platform differences:
  // - Undo and Redo are custom items, because predefined items have fixed
  //   keys, and Linux skips the predefined Undo, Redo, Hide, Quit, … items
  //   (muda). Select All is a custom Alt+A item on Linux, because Ctrl+A
  //   moves to the line start in the Linux editor.
  // - On Linux the predefined Cut/Copy/Paste only show their keys, and the
  //   keys reach the page as before. Clicking them does nothing, because
  //   that needs Tauri's `linux-libxdo` feature, which works on X11 only.
  // - macOS Hide is the predefined item, with its fixed Cmd+H; History uses
  //   Cmd+Shift+H, and Settings › Shortcuts refuses Cmd+H.
  // - GTK never matches Shift+[ / Shift+] (the key arrives as `{` / `}`),
  //   so on Linux the page handles Previous/Next Tab keys.
  async 'dez.controller/menu/install' (): Promise<void> {
    // `npm run dev` runs in a plain browser, which has no native menu.
    if (menuInstalled || !isTauri()) return
    menuInstalled = true
    const checkForUpdates: MenuItemOptions = {
      text: 'Check for Updates…',
      action: () => void sbp('dez.controller/checkForUpdates'),
    }
    // macOS gets no icon: AppKit's About panel shows the app icon by itself.
    const aboutIcon = isMacPlatform
      ? undefined
      : await loadAboutIcon().catch((error: unknown) => {
        console.error('Failed to load the About Dez icon:', error)
        return undefined
      })
    const about: PredefinedMenuItemOptions = {
      text: 'About Dez',
      item: {
        About: {
          name: 'Dez',
          version: __APP_VERSION__,
          website: DEZ_REPO_URL,
          websiteLabel: 'Dez on GitHub',
          icon: aboutIcon,
        },
      },
    }

    try {
      shortcutMenuItems.clear()
      const shortcuts = sbp('dez.model/settings/shortcuts') as readonly Shortcut[]
      const settings = await shortcutMenuItem(shortcuts, 'settings', {
        text: 'Settings…',
        action: () => sbp('dez.model/settings/toggle'),
      })
      const help = await Submenu.new({
        text: 'Help',
        items: [
          { text: 'Dez Help', action: () => sbp('dez.model/settings/helpOpen') },
          { text: 'Keyboard Shortcuts', action: () => sbp('dez.model/settings/open', 'shortcuts') },
          { text: 'Dez on GitHub', action: () => sbp('dez.controller/openUrl', DEZ_REPO_URL) },
          SEPARATOR,
          {
            text: 'Developer Console',
            action: () => {
              sbp('dez.native/openDevtools').catch((error: unknown) => console.error('Failed to open the developer console:', error))
            },
          },
          ...(isMacPlatform ? [] : [SEPARATOR, checkForUpdates, about]),
        ],
      })
      const windowMenu = await Submenu.new({
        text: 'Window',
        items: [
          ...(isMacPlatform ? [{ item: 'Minimize' }, { item: 'Maximize', text: 'Zoom' }, SEPARATOR] satisfies PredefinedMenuItemOptions[] : []),
          await shortcutMenuItem(shortcuts, 'previousTab', { text: 'Previous Tab', action: () => sbp('dez.controller/goToTab', { step: -1 }) }),
          await shortcutMenuItem(shortcuts, 'nextTab', { text: 'Next Tab', action: () => sbp('dez.controller/goToTab', { step: 1 }) }),
          SEPARATOR,
          ...await Promise.all(([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => shortcutMenuItem(shortcuts, `goToTab${n}`, {
            text: `Tab ${n}`,
            action: () => sbp('dez.controller/goToTab', { index: n - 1 }),
          }))),
        ],
      })
      const menu = await Menu.new({
        items: [
          ...(isMacPlatform
            ? [{
                text: 'Dez',
                items: [
                  about,
                  checkForUpdates,
                  SEPARATOR,
                  settings,
                  SEPARATOR,
                  { item: 'Services' },
                  SEPARATOR,
                  { item: 'Hide', text: 'Hide Dez' },
                  { item: 'HideOthers' },
                  { item: 'ShowAll' },
                  SEPARATOR,
                  { item: 'Quit', text: 'Quit Dez' },
                ] satisfies Array<MenuItem | MenuItemOptions | PredefinedMenuItemOptions>,
              }]
            : []),
          {
            text: 'File',
            items: [
              await shortcutMenuItem(shortcuts, 'newTab', { text: 'New Tab', action: () => sbp('dez.controller/newTab') }),
              await shortcutMenuItem(shortcuts, 'reopenClosedTab', { text: 'Reopen Closed Tab', action: () => sbp('dez.model/tabs/reopenClosed') }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'saveAs', {
                text: 'Save As Markdown…',
                action: () => void sbp('dez.controller/saveConversationAs', sbp('dez.model/tabs/activeId')),
              }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'closeTab', {
                text: 'Close Tab',
                action: () => void sbp('dez.controller/closeTab', sbp('dez.model/tabs/activeId'), { panelFirst: true }),
              }),
              // Closing the last window exits, as the window close button does.
              ...(isMacPlatform
                ? []
                : [SEPARATOR, await shortcutMenuItem(shortcuts, 'quit', {
                    text: 'Quit',
                    action: () => {
                      getCurrentWindow().close().catch((error) => console.error('Failed to close the window:', error))
                    },
                  })]),
            ],
          },
          {
            text: 'Edit',
            items: [
              await shortcutMenuItem(shortcuts, 'undo', { text: 'Undo', action: () => sbp('dez.editor/runKeyBinding', 'undo', 'undo') }),
              await shortcutMenuItem(shortcuts, 'redo', { text: 'Redo', action: () => sbp('dez.editor/runKeyBinding', 'redo', 'redo') }),
              SEPARATOR,
              { item: 'Cut' },
              { item: 'Copy' },
              await shortcutMenuItem(shortcuts, 'copyMarkdown', { text: 'Copy Markdown', action: () => sbp('dez.editor/copyMarkdown') }),
              { item: 'Paste' },
              isMacPlatform
                ? { item: 'SelectAll' }
                : await shortcutMenuItem(shortcuts, 'selectAll', {
                    text: 'Select All',
                    action: () => sbp('dez.editor/runKeyBinding', 'selectAll', 'selectAll'),
                  }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'deleteLine', {
                text: 'Delete Line',
                action: () => sbp('dez.editor/runKeyBinding', 'deleteLine', 'none'),
              }),
              await shortcutMenuItem(shortcuts, 'duplicateLine', {
                text: 'Duplicate Line',
                action: () => sbp('dez.editor/runKeyBinding', 'duplicateLine', 'none'),
              }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'find', { text: 'Find…', action: () => sbp('dez.editor/openFind') }),
              await shortcutMenuItem(shortcuts, 'findNext', { text: 'Find Next', action: () => sbp('dez.editor/selectFindMatch', 'next') }),
              await shortcutMenuItem(shortcuts, 'findPrevious', { text: 'Find Previous', action: () => sbp('dez.editor/selectFindMatch', 'previous') }),
              ...(isMacPlatform ? [] : [SEPARATOR, settings]),
            ],
          },
          {
            text: 'Conversation',
            items: [
              await shortcutMenuItem(shortcuts, 'submit', { text: 'Send', action: () => sbp('dez.editor/runKeyBinding', 'submit') }),
              await shortcutMenuItem(shortcuts, 'stop', { text: 'Stop', action: () => sbp('dez.stream/stop', sbp('dez.model/tabs/activeId')) }),
              await shortcutMenuItem(shortcuts, 'newMessage', {
                text: 'New Message',
                action: () => sbp('dez.editor/runKeyBinding', 'newMessage', 'insertLineBreak'),
              }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'addCursorAbove', {
                text: 'Add Cursor Above',
                action: () => sbp('dez.editor/runKeyBinding', 'addCursorAbove', 'none'),
              }),
              await shortcutMenuItem(shortcuts, 'addCursorBelow', {
                text: 'Add Cursor Below',
                action: () => sbp('dez.editor/runKeyBinding', 'addCursorBelow', 'none'),
              }),
            ],
          },
          {
            text: 'View',
            items: [
              await shortcutMenuItem(shortcuts, 'history', { text: 'History', action: () => sbp('dez.model/settings/historyToggle') }),
              SEPARATOR,
              await shortcutMenuItem(shortcuts, 'increaseFontSize', {
                text: 'Increase Font Size',
                action: () => sbp('dez.model/settings/changeEditorFontSize', 1),
              }),
              await shortcutMenuItem(shortcuts, 'decreaseFontSize', {
                text: 'Decrease Font Size',
                action: () => sbp('dez.model/settings/changeEditorFontSize', -1),
              }),
            ],
          },
          windowMenu,
          help,
        ],
      })
      await menu.setAsAppMenu()
      // macOS adds its own items to the menus that NSApp knows as the Window
      // menu (the list of the app's windows) and the Help menu. muda finds
      // the NSMenu of a submenu through the current app menu, so these calls
      // come after `setAsAppMenu`.
      if (isMacPlatform) {
        await windowMenu.setAsWindowsMenuForNSApp()
        await help.setAsHelpMenuForNSApp()
      }
      // `immediate` also applies a key change made while the menu was built.
      watch(() => sbp('dez.model/settings/shortcuts') as readonly Shortcut[], () => {
        void sbp('okTurtles.eventQueue/queueEvent', 'dez.controller/menu/accelerators', updateAccelerators)
      }, { immediate: true })
    } catch (error) {
      menuInstalled = false
      console.error('Failed to install the app menu:', error)
    }
  },

  // Removes every shortcut menu accelerator while `suspended` is true, and
  // gives them back after; see `acceleratorsSuspended`. Without the menu
  // (`npm run dev`) there is nothing to change.
  'dez.controller/menu/suspendAccelerators' (suspended: boolean): Promise<void> {
    acceleratorsSuspended = suspended
    return sbp('okTurtles.eventQueue/queueEvent', 'dez.controller/menu/accelerators', updateAccelerators)
  },

  // The context menu of an image, a clip, a font, or an app in the editor,
  // at the pointer. Its "Reveal in File Manager" shows `file` in the
  // system file manager; `file` is null for an asset with no file on this
  // computer (a missing image, a clip that plays from its URL only, a font
  // whose file is gone), and the item is then disabled. An image, a clip,
  // or a font also gives `export`, for its "Export…" item
  // (`dez.controller/exportAsset`): null disables the item (an asset whose
  // bytes are gone), and an app, which is no asset, gives none, so its
  // menu has no such item.
  // A native menu gives the platform's look and keys with no new UI. A new
  // menu for each popup is simpler than one shared menu whose item changes.
  // Without Tauri (`npm run dev`) there is no menu, and the webview's own
  // menu does not show either (the widgets cancel the event).
  'dez.controller/menu/popupAsset' ({ file, export: asset }: { file: string | null, export?: AssetExport | null }): Promise<void> {
    if (!isTauri()) return Promise.resolve()
    const items: MenuItemOptions[] = [file === null
      ? { text: REVEAL_ITEM, enabled: false }
      : { text: REVEAL_ITEM, action: () => void sbp('dez.controller/revealInFileManager', file) }]
    if (asset !== undefined) {
      items.push(asset === null
        ? { text: 'Export…', enabled: false }
        : { text: 'Export…', action: () => void sbp('dez.controller/exportAsset', asset) })
    }
    return popupContextMenu('asset', items)
  },

  // The context menu of a tab, at the pointer. "Reveal in File Manager"
  // shows the file of the conversation of the tab
  // (`dez.controller/revealConversation`), "Open Work Folder" opens its
  // work folder (`dez.controller/openAppFolder`), and "Delete…" deletes
  // the conversation after a question (`dez.controller/deleteConversation`).
  // They act on the tab of the click, also when it is not the active tab:
  // a context click switches no tab. A tab with no text has no file, and
  // its close deletes its work folder, so every item is disabled for it.
  // Open Work Folder is also disabled for a conversation id that names no
  // folder (`conversationWorkFolder`). Without Tauri there is no menu, as
  // with `popupAsset`.
  'dez.controller/menu/popupTab' (tabId: string): Promise<void> {
    if (!isTauri()) return Promise.resolve()
    const conversation = sbp('dez.model/tabs/conversationInfo', tabId) as ConversationInfo | null
    const openWork = 'Open Work Folder'
    const remove = 'Delete…'
    return popupContextMenu('tab', conversation === null
      ? [{ text: REVEAL_ITEM, enabled: false }, { text: openWork, enabled: false }, SEPARATOR, { text: remove, enabled: false }]
      : [
          { text: REVEAL_ITEM, action: () => void sbp('dez.controller/revealConversation', tabId) },
          conversationWorkFolder(conversation.id) === null
            ? { text: openWork, enabled: false }
            : { text: openWork, action: () => void sbp('dez.controller/openAppFolder', { conversation: conversation.id }) },
          SEPARATOR,
          { text: remove, action: () => void sbp('dez.controller/deleteConversation', conversation.id, { confirmTitle: conversation.title }) },
        ])
  },
})
