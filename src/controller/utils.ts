import sbp from '@sbp/sbp'
import { openPath, openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import { appNamed } from '../model/tools/appsTool'
import { conversationWorkFolder } from '../model/tools/conversationWork'
import { errorText, rawErrorText } from '../utils/errorText'
import { pathWithTilde } from '../utils/homePath'
import type { AppFileRoot } from './nativeTypes'

// The user's home folder, read once at the app start (`readHomeFolder`):
// the folder does not change while the app runs. Null before the read, and
// when it failed.
let homeFolder: string | null = null

/** Reads the user's home folder for `dez.controller/displayPath`. The app
 *  start calls it before it restores the tabs, so that a player shows the
 *  path of its file in the `~` form from its first render. */
export async function readHomeFolder(): Promise<void> {
  try {
    homeFolder = await sbp('dez.native/homeDir') as string
  } catch (error) {
    console.error('Failed to read the home folder:', error)
  }
}

export default sbp('sbp/selectors/register', {
  'dez.controller/openUrl' (url: string): void {
    if (!url || typeof url !== 'string') {
      throw Error('sbp("dez.controller/openUrl") failed - "url" is required and must be a string')
    }

    openUrl(url).catch((error) => {
      console.error('Failed to open URL:', error)
    })
  },

  // Opens a folder of Dez in the file manager of the system: the Dez
  // folder; with `app`, the folder of that app (Settings › Apps): an app of
  // the user is in `apps/`, and a built-in app in the folder of the
  // program; with `conversation`, the work folder of that conversation
  // (Open Work Folder of the tab menu). Dez makes a missing work folder
  // first: a conversation whose code never ran has none yet, and the user
  // can put files there for its runs. The capabilities allow `openPath`
  // only on these folders (`opener:allow-open-path` in
  // src-tauri/capabilities/default.json), and the plugin refuses a path
  // that is a link to another place. `get_app_dir` creates ~/.config/dez
  // if it is missing.
  async 'dez.controller/openAppFolder' ({ app, conversation }: { app?: string, conversation?: string } = {}): Promise<void> {
    let folder: string | null = null
    try {
      if (conversation !== undefined) {
        const work = conversationWorkFolder(conversation)
        // The tab menu disables its item for an id that names no folder.
        if (work === null) return
        const appDir = await sbp('dez.native/getAppDir') as string
        await sbp('dez.native/createFolder', work)
        // Set only when the folder is there: the error toast tells the user
        // to open by hand only a folder that Dez made.
        folder = `${appDir}/${work}`
      } else if (app === undefined) {
        folder = await sbp('dez.native/getAppDir') as string
      } else {
        const path = appNamed(app)
        folder = `${await sbp('dez.native/getAppDir', path.root) as string}/${path.file}`
      }
      await openPath(folder)
    } catch (error) {
      if (app === undefined && conversation === undefined) {
        console.error('Failed to open the Dez folder:', error)
        sbp('dez.ui/toast', 'app-global', {
          title: 'Could not open the Dez folder',
          message: errorText('The system did not open the Dez folder in a file manager. Open the folder ~/.config/dez by hand.', rawErrorText(error)),
          variant: 'error',
        })
        return
      }
      // The path tells the user where to find the folder by hand.
      const place = folder === null ? '' : ` It is at ${sbp('dez.controller/displayPath', folder) as string}.`
      if (conversation !== undefined) {
        console.error('Failed to open the work folder of a conversation:', error)
        sbp('dez.ui/toast', 'app-global', {
          title: 'Could not open the work folder',
          message: errorText(folder === null
            ? 'Dez could not make the work folder of the conversation, so there is no folder to open. The details tell why. Fix that problem, then try again.'
            : `The system did not open the work folder of the conversation in a file manager. Open it by hand.${place}`, rawErrorText(error)),
          variant: 'error',
        })
        return
      }
      console.error(`Failed to open the folder of the app ${JSON.stringify(app)}:`, error)
      sbp('dez.ui/toast', 'app-global', {
        title: `Could not open the folder of the app ${app}`,
        message: errorText(`The system did not open the folder of the app in a file manager. Open it by hand.${place}`, rawErrorText(error)),
        variant: 'error',
      })
    }
  },

  // Shows a file in the system file manager. `opener:default` allows
  // `revealItemInDir` on every path. On macOS, Finder selects it. On
  // Linux, the opener plugin asks the org.freedesktop.FileManager1 D-Bus
  // service (Dolphin, Nautilus, …) to select it. Without that service the
  // reveal fails: the plugin's portal fallback (2.5.3) calls the bus name
  // org.freedesktop.portal.OpenURI, which no portal owns. Then the user sees
  // the error toast.
  async 'dez.controller/revealInFileManager' (path: string): Promise<void> {
    try {
      await revealItemInDir(path)
    } catch (error) {
      console.error('Failed to show the file in the file manager:', error)
      const shownPath = sbp('dez.controller/displayPath', path) as string
      // The path tells the user where to find the file by hand.
      sbp('dez.ui/toast', 'app-global', {
        title: 'Could not show the file',
        message: errorText(`The file manager did not show the file. Find it by hand: it is at ${shownPath}.`, rawErrorText(error)),
        variant: 'error',
      })
    }
  },

  // The absolute path `path` as the UI shows it: `~` in place of the user's
  // home folder (`pathWithTilde`). Synchronous, so that a text that holds a
  // path is whole from its first render (the `aria-label` of the clock of a
  // clip, which a screen reader tells at the first focus). Before the read
  // of the home folder (`readHomeFolder`), or when it failed, the path
  // comes back as it is.
  'dez.controller/displayPath' (path: string): string {
    return homeFolder === null ? path : pathWithTilde(path, homeFolder)
  },

  // The folder of the file root `root` as the UI shows it (`displayPath`),
  // for a text that tells the user where Dez keeps its files. Null when the
  // folder cannot be read (a system with no cache folder): the caller words
  // the place without a path then.
  async 'dez.controller/displayAppDir' (root: AppFileRoot = 'app'): Promise<string | null> {
    try {
      return sbp('dez.controller/displayPath', await sbp('dez.native/getAppDir', root)) as string
    } catch (error) {
      console.error(`Failed to read the folder of the file root "${root}":`, error)
      return null
    }
  },
})
