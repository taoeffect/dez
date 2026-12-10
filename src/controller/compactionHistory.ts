import sbp from '@sbp/sbp'
import type { Section } from '../model/chat/types'
import { compactionHistoryFiles, historyAssetFiles, nextHistoryNumber } from '../model/streams/compactionHistory'
import type { FoundAsset } from '../model/streams/mediaRequest'
import type { AppsPath } from '../model/tools/appsTool'
import { COMPACTION_HISTORY_FOLDER, COMPACTION_HISTORY_VIRTUAL_FOLDER, conversationWorkFolder } from '../model/tools/conversationWork'
import type { AppFileEntry } from './nativeTypes'

// The files of the compaction history (model/streams/compactionHistory.ts)
// in the work folder of a conversation: their save at a compaction, and
// their delete when the tab does not take the result of that compaction.
// The cleanups of Settings read them (controller/unusedFiles.ts). It
// registers no selector.

/** A file of the compaction history: its path from the app root, and its
 *  path as a model names it (`/work/compaction-history/compaction-001.md`). */
export type HistoryPath = Pick<AppsPath, 'file' | 'virtual'>

/** The saved history of a compaction: its number (`historyFileName`),
 *  which the marks of the notes name, and the paths of its files, in the
 *  order of their parts. */
export interface SavedHistory {
  number: number
  files: HistoryPath[]
}

/** Saves the history of a compaction of the conversation `conversationId`:
 *  the text of `sections`, the sections that the compaction replaces, with
 *  the number of the message of each user section of `numbers`, and the
 *  list of the stored files of `found`, the assets of that text
 *  (`compactionHistoryFiles`, `historyAssetFiles`).
 *
 *  A failure fails no compaction: it is logged, the files that were saved
 *  are deleted, and it gives null, so that the notes name no file. A
 *  conversation whose id names no work folder (`conversationWorkFolder`)
 *  gets no history; a missing folder is made. */
export async function saveCompactionHistory(conversationId: string, sections: readonly Section[], numbers: ReadonlyMap<number, number>, found: readonly FoundAsset[]): Promise<SavedHistory | null> {
  const work = conversationWorkFolder(conversationId)
  if (work === null) return null
  const folder = `${work}/${COMPACTION_HISTORY_FOLDER}`
  const written: HistoryPath[] = []
  try {
    const appDir = await sbp('dez.native/getAppDir') as string
    const cacheDir = await sbp('dez.native/getAppDir', 'cache') as string
    // The folders too: a file cannot take the name of a folder.
    const entries = await Promise.all([false, true].map((folders) => sbp('dez.native/listAppFiles', folder, 'app', { folders }) as Promise<AppFileEntry[]>))
    const number = nextHistoryNumber(entries.flat().map((entry) => entry.name))
    const files = compactionHistoryFiles(sections, number, numbers, historyAssetFiles(found, appDir, cacheDir))
    // Only the user can open the folder; a save makes a missing folder
    // with the default mode.
    await sbp('dez.native/createFolder', folder, 'app')
    for (const { name, text } of files) {
      // Kept before the save: a save that fails can leave a part of its
      // file.
      const path = { file: `${folder}/${name}`, virtual: `${COMPACTION_HISTORY_VIRTUAL_FOLDER}/${name}` }
      written.push(path)
      await sbp('dez.native/saveAppFile', path.file, text, 'app')
    }
    return { number, files: written }
  } catch (error) {
    console.error('Failed to save the compaction history of a conversation:', error)
    await discardCompactionHistory(written)
    return null
  }
}

/** Deletes the history files `paths` of a compaction whose result the tab
 *  did not take. A delete that fails is logged, and fails nothing. */
export async function discardCompactionHistory(paths: readonly HistoryPath[]): Promise<void> {
  await Promise.all(paths.map(async ({ file }) => {
    try {
      await sbp('dez.native/deleteAppFile', file, 'app')
    } catch (error) {
      console.error('Failed to delete a file of the compaction history:', error)
    }
  }))
}
