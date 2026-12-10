import sbp from '@sbp/sbp'
import { parseAppStateJson, serializeAppStateJson } from './appState'
import { parseConversation, serializeConversation, serializeConversationAsMarkdown } from './conversationFormat'
import { parseModelCacheJson, serializeModelCacheJson } from './modelCache'
import { parsePromptsJson, serializePromptsJson } from './prompts'
import { searchConversationFiles, staleConversationIds } from './search'
import type { AppStatePayload, ConversationData, ConversationFile, ConversationSearchOutcome, ModelCache, PromptData } from './types'

// File names under ~/.config/dez/ passed to the generic native app-file I/O.
const APP_STATE_FILE = 'app_state.json'
const PROMPTS_FILE = 'prompts.json'
const MODEL_CACHE_FILE = 'model_cache.json'
// The folder of the conversation files, relative to the app folder.
const CONVERSATIONS_FOLDER = 'conversations'

// The characters that a conversation id keeps in the name of its file. The
// native conversation commands drop every other character from an id
// (`sanitize_id` in src-tauri/src/persistence.rs).
const ID_FILE_CHARACTERS = 'A-Za-z0-9_-'
const DROPPED_ID_CHARACTERS = new RegExp(`[^${ID_FILE_CHARACTERS}]`, 'g')

// The stem of a file that Dez can open as a conversation: no id opens a file
// whose stem holds another character (a file that the user put into the
// folder).
const CONVERSATION_FILE_STEM = new RegExp(`^[${ID_FILE_CHARACTERS}]*$`)

// The names of the conversation files, from two listings, because each one
// leaves something out. `listAppFiles` rejects when the folder cannot be
// read, but it lists no link. `listConversationFiles` lists a link too (Dez
// opens a conversation whose file is a link), but it gives an empty list
// for a folder that it cannot read.
async function conversationFileNames(): Promise<Set<string>> {
  const files = await sbp('dez.native/listAppFiles', CONVERSATIONS_FOLDER) as Array<{ name: string }>
  const conversations = await sbp('dez.native/listConversationFiles', false) as ConversationFile[]
  return new Set([
    ...files.map((file) => file.name).filter((name) => name.endsWith('.md')),
    ...conversations.filter((file) => CONVERSATION_FILE_STEM.test(file.id)).map((file) => `${file.id}.md`),
  ])
}

// App code reads and writes the files under ~/.config/dez/ only through
// these selectors, which own the file formats. They reach the disk only
// through `dez.native/*` (src/controller/native.ts), the one frontend layer
// that calls the raw Tauri file commands. The stored files under assets/
// hold raw bytes with no Dez format, so their controllers (images.ts,
// media.ts, shownPictures.ts) use the `dez.native/*` app-file selectors.
export default sbp('sbp/selectors/register', {
  async 'dez.persistence/saveConversation' (data: ConversationData): Promise<void> {
    try {
      await sbp('dez.native/saveConversationFile', data.id, serializeConversation(data))
    } catch (error) {
      console.error('Failed to save conversation:', error)
      throw error
    }
  },

  // Writes the conversation as plain Markdown. `path` must be the exact path
  // that the save dialog returned; the fs scope allows no other path.
  async 'dez.persistence/exportConversation' (data: ConversationData, path: string): Promise<void> {
    try {
      await sbp('dez.native/writeTextFile', path, serializeConversationAsMarkdown(data))
    } catch (error) {
      console.error('Failed to export conversation:', error)
      throw error
    }
  },

  async 'dez.persistence/loadConversation' (id: string): Promise<ConversationData> {
    try {
      const content = await sbp('dez.native/loadConversationFile', id) as string
      return parseConversation(id, content)
    } catch (error) {
      console.error('Failed to load conversation:', error)
      throw error
    }
  },

  // Full-text search over saved conversations. An empty/whitespace query
  // returns every conversation (this replaces the old plain listing), so the
  // panel uses one selector for both listing and searching. Parse work is
  // cached per file mtime inside searchConversationFiles; file contents are
  // fetched only for files the cache considers stale, so repeated panel
  // opens/keystrokes cost O(changed files) in file I/O. `total` is the
  // query-independent conversation count, taken from the listing already in
  // hand so the history header stays correct while results are filtered.
  async 'dez.persistence/searchConversations' (query: string): Promise<ConversationSearchOutcome> {
    try {
      let files = await sbp('dez.native/listConversationFiles', false) as ConversationFile[]
      const stale = new Set(staleConversationIds(files))
      if (files.length > 0 && stale.size === files.length) {
        // Cold start (nothing usable cached): one full-content listing beats
        // N per-file invoke round-trips.
        files = await sbp('dez.native/listConversationFiles', true) as ConversationFile[]
      } else if (stale.size > 0) {
        const loaded = await Promise.all([...stale].map(async (id): Promise<[string, string] | null> => {
          try {
            return [id, await sbp('dez.native/loadConversationFile', id) as string]
          } catch (error) {
            // File vanished between listing and load (e.g. deleted); skip it
            // this round — the next listing simply won't include it.
            console.error('Failed to load conversation for search:', id, error)
            return null
          }
        }))
        const contentById = new Map(loaded.filter((entry): entry is [string, string] => entry !== null))
        files = files.flatMap((file) => {
          if (!stale.has(file.id)) return [file]
          const content = contentById.get(file.id)
          return content === undefined ? [] : [{ ...file, content }]
        })
      }
      return { total: files.length, results: searchConversationFiles(files, query) }
    } catch (error) {
      console.error('Failed to search conversations:', error)
      throw error
    }
  },

  // Deletes only the conversation file. The stored files that it names
  // stay: another text (a second conversation, a saved prompt) can still
  // name them, and Delete Unreferenced Files finds the rest.
  async 'dez.persistence/deleteConversation' (id: string): Promise<void> {
    try {
      await sbp('dez.native/deleteConversationFile', id)
    } catch (error) {
      console.error('Failed to delete conversation:', error)
      throw error
    }
  },

  // The path of the file of the conversation `id`, for a place that shows
  // the file to the user (Reveal in File Manager of the tab menu, an error
  // toast). The id loses the characters that the native conversation
  // commands drop, so the path names the file that they read and write.
  async 'dez.persistence/conversationFilePath' (id: string): Promise<string> {
    try {
      const appDir = await sbp('dez.native/getAppDir') as string
      return `${appDir}/${CONVERSATIONS_FOLDER}/${id.replace(DROPPED_ID_CHARACTERS, '')}.md`
    } catch (error) {
      console.error('Failed to read the folder of the conversations:', error)
      throw error
    }
  },

  // Gives the raw text of each saved conversation to `visit`, one file at a
  // time: `index` counts from 0, and `count` is the number of files. It is
  // for a reader that must see every conversation (the cleanup of unused
  // stored files, src/controller/unusedFiles.ts). So any failure rejects: a
  // part of the conversations must never pass for all of them. The text is
  // not parsed, so a file that the parser refuses is read too.
  async 'dez.persistence/eachConversationText' (visit: (text: string, index: number, count: number) => void): Promise<void> {
    try {
      const names = await conversationFileNames()
      // Not `loadConversationFile`: it rejects for a file that is not UTF-8.
      // Here such bytes read as U+FFFD, and the rest of the text counts.
      const decoder = new TextDecoder()
      let index = 0
      for (const name of names) {
        const bytes = await sbp('dez.native/loadAppFileBytes', `${CONVERSATIONS_FOLDER}/${name}`) as Uint8Array
        visit(decoder.decode(bytes), index++, names.size)
      }
    } catch (error) {
      console.error('Failed to read the conversations:', error)
      throw error
    }
  },

  // The ids of the saved conversations: the stems of the conversation
  // files. It is for a reader that must see every conversation (the cleanup
  // of the work folders of the conversations, src/controller/
  // unusedFiles.ts, deletes the folder of an id that is not here). So any
  // failure rejects: a part of the ids must never pass for all of them.
  async 'dez.persistence/conversationIds' (): Promise<string[]> {
    try {
      return [...await conversationFileNames()].map((name) => name.slice(0, -'.md'.length))
    } catch (error) {
      console.error('Failed to list the conversations:', error)
      throw error
    }
  },

  // The writes go one after another (as the prompts do): two Tauri calls
  // can end out of order, and an old state must never land last. The open
  // jobs (`openJobs`) save at each change, so writes come close together.
  async 'dez.persistence/saveAppState' (state: AppStatePayload): Promise<void> {
    try {
      const snapshot = serializeAppStateJson(state)
      await sbp('okTurtles.eventQueue/queueEvent', 'dez.persistence/appState', ['dez.native/saveAppFile', APP_STATE_FILE, snapshot])
    } catch (error) {
      console.error('Failed to save app state:', error)
      throw error
    }
  },

  async 'dez.persistence/loadAppState' (): Promise<AppStatePayload> {
    try {
      const content = await sbp('dez.native/loadAppFile', APP_STATE_FILE) as string
      return parseAppStateJson(content)
    } catch (error) {
      console.error('Failed to load app state:', error)
      throw error
    }
  },

  async 'dez.persistence/savePrompts' (prompts: PromptData[]): Promise<void> {
    try {
      const snapshot = serializePromptsJson(prompts)
      await sbp('okTurtles.eventQueue/queueEvent', 'dez.persistence/prompts', ['dez.native/saveAppFile', PROMPTS_FILE, snapshot])
    } catch (error) {
      console.error('Failed to save prompts:', error)
      throw error
    }
  },

  async 'dez.persistence/loadPrompts' (): Promise<PromptData[]> {
    try {
      const content = await sbp('dez.native/loadAppFile', PROMPTS_FILE) as string
      return parsePromptsJson(content)
    } catch (error) {
      console.error('Failed to load prompts:', error)
      throw error
    }
  },

  async 'dez.persistence/saveModelCache' (cache: ModelCache): Promise<void> {
    try {
      const snapshot = serializeModelCacheJson(cache)
      await sbp('okTurtles.eventQueue/queueEvent', 'dez.persistence/modelCache', ['dez.native/saveAppFile', MODEL_CACHE_FILE, snapshot])
    } catch (error) {
      console.error('Failed to save model cache:', error)
      throw error
    }
  },

  async 'dez.persistence/loadModelCache' (): Promise<ModelCache> {
    try {
      const content = await sbp('dez.native/loadAppFile', MODEL_CACHE_FILE) as string
      return parseModelCacheJson(content)
    } catch (error) {
      console.error('Failed to load model cache:', error)
      throw error
    }
  },
})
