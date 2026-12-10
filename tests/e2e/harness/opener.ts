import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { E2EBrowser } from './session'

// The real opener plugin, for the specs of the items that open a folder in
// a file manager (Open Folder of Settings › Apps, Open Work Folder of the
// tab menu). A fake `xdg-open`, first on the PATH of the app, records each
// path that the plugin opens (the `open` crate tries `xdg-open` first on
// Linux), and no file manager opens. The scope of the capabilities still
// decides what the plugin opens (`openPathError`).

/** A fake `xdg-open` (`fakeOpener`). */
export interface FakeOpener {
  /** The variables that put the fake first on the PATH of the app: pass
   *  them to `startApp`. */
  env: Record<string, string>
  /** Each path that the plugin opened, in order. */
  openedPaths: () => Promise<string[]>
  /** Deletes the fake and its record. Call it after the app stops. */
  remove: () => Promise<void>
}

/** Makes a fake `xdg-open` in a new temp folder. */
export async function fakeOpener (): Promise<FakeOpener> {
  const bin = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dez-e2e-opener-'))
  const log = path.join(bin, 'opened.txt')
  await fs.promises.writeFile(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`, { mode: 0o755 })
  return {
    env: { PATH: `${bin}:${process.env.PATH ?? ''}` },
    openedPaths: async () => fs.existsSync(log) ? (await fs.promises.readFile(log, 'utf8')).split('\n').filter((line) => line !== '') : [],
    remove: () => fs.promises.rm(bin, { recursive: true, force: true }),
  }
}

/** A call of the opener plugin with `target`, as the page of Dez can make
 *  one: the scope of the capabilities decides. Gives the error text, or
 *  null when the plugin opened the path. */
export async function openPathError (browser: E2EBrowser, target: string): Promise<string | null> {
  return browser.execute(async (wanted: string) => {
    const internals = Reflect.get(window, '__TAURI_INTERNALS__') as {
      invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>
    }
    try {
      await internals.invoke('plugin:opener|open_path', { path: wanted })
      return null
    } catch (error) {
      return String(error)
    }
  }, target)
}
