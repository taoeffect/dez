// The work folder of a conversation: one folder of `work/` in the app root
// for each conversation, which the code of its runs reads and changes
// (a `js_eval` run, the run of a script app), and where each compaction
// saves the text that it replaces (`CONVERSATION_HISTORY_FOLDER`). Its files
// stay from one run to the next, and they go with the conversation
// (`dez.controller/deleteConversation`, `dez.controller/closeTab`); Delete
// Unreferenced Files deletes the folder of a conversation that is gone
// (controller/unusedFiles.ts), and a compaction keeps an asset that one of
// its files names, but for its conversation history
// (controller/compactionApps.ts). The Dez tools that write files refuse a
// path of the conversation history (`isConversationHistoryPath`); the code of
// a run can still change it, as the OS rule of a run opens the whole work
// folder. A model names it `/work`
// (`WORK_VIRTUAL_ROOT`, `textForModel` in jsEval.ts), so no text for it
// holds a path of the computer. Rust makes the folder, and lets a run of
// Deno open it (`conversation_folder`, src-tauri/src/bundled_tools.rs).
//
// It is not a work folder of the cache root (workFolders.ts): that one is
// the folder of one call, which a model knows as `/run`.

/** The folder of the app root that holds the work folders of the
 *  conversations, one folder each (`CONVERSATION_WORK_FOLDERS` in
 *  src-tauri/src/persistence.rs). */
export const CONVERSATION_WORK_ROOT = 'work'

/** What a model reads for the work folder of its conversation in every
 *  path. */
export const WORK_VIRTUAL_ROOT = '/work'

/** Whether `text` is the work folder or a path in it. */
export function isWorkVirtualPath(text: string): boolean {
  return text === WORK_VIRTUAL_ROOT || text.startsWith(`${WORK_VIRTUAL_ROOT}/`)
}

/** The folder of the work folder of a conversation that holds its
 *  conversation history: the text of the conversation before each of its
 *  compactions (streams/compactionHistory.ts). */
export const CONVERSATION_HISTORY_FOLDER = 'conversation-history'

/** What a model reads for the folder of the conversation history. */
export const CONVERSATION_HISTORY_VIRTUAL_FOLDER = `${WORK_VIRTUAL_ROOT}/${CONVERSATION_HISTORY_FOLDER}`

// The name of a history file is `compaction-<number>.md`, and of a part of
// one `compaction-<number>-part-<part>.md`. The number has at least 3
// digits, so that the names sort in the order of the compactions up to
// 999. The rules of the names are here, not with the files that have them
// (streams/compactionHistory.ts), so that the notes of a compaction
// (chat/compactionNotes.ts) name a file by them with no import cycle.
const HISTORY_NUMBER_DIGITS = 3
const HISTORY_FILE_NAME = /^compaction-(\d+)(?:-part-\d+)?\.md$/

/** Whether `name` has the form of the name of a history file or of a part
 *  of one (`historyFileName`). */
export function isHistoryFileName(name: string): boolean {
  return HISTORY_FILE_NAME.test(name)
}

/** The name of history file `number`, or of its part `part` (from 1). */
export function historyFileName(number: number, part?: number): string {
  const stem = `compaction-${String(number).padStart(HISTORY_NUMBER_DIGITS, '0')}`
  return part === undefined ? `${stem}.md` : `${stem}-part-${part}.md`
}

/** The number of the next history file of a folder whose files have the
 *  names `names`: one more than the highest number of a history file
 *  there, or 1 for none. The count of the compaction tag is no source: a
 *  user who deletes the block starts that count again, and a name would be
 *  taken. A gap that a deleted file left stays. */
export function nextHistoryNumber(names: Iterable<string>): number {
  let highest = 0
  for (const name of names) {
    const number = Number(HISTORY_FILE_NAME.exec(name)?.[1] ?? 0)
    // The user or code can name a file with any count of digits.
    if (Number.isSafeInteger(number)) highest = Math.max(highest, number)
  }
  return highest + 1
}

/** Whether `path`, from the work folder (`conversation-history/notes.md`), is
 *  the folder of the conversation history or a path in it: the one rule of
 *  the refusals of the Dez tools (`isConversationHistoryPath`) and of the
 *  mention scan of a compaction (`workMentionFolder` in
 *  streams/compactionApps.ts). */
export function isInConversationHistory(path: string): boolean {
  // The default macOS file system ignores case: Conversation-History is the
  // same folder there. On Linux the rule also takes a folder whose name
  // differs from the history only in case, so that it is the same rule on
  // each system.
  const lowerPath = path.toLowerCase()
  return lowerPath === CONVERSATION_HISTORY_FOLDER || lowerPath.startsWith(`${CONVERSATION_HISTORY_FOLDER}/`)
}

/** Whether the path `virtual`, as a model writes it, is the folder of the
 *  conversation history or a path in it. The Dez tools that change files
 *  refuse such a path (`checkChangeable` in appsTool.ts, the `save_to` of
 *  `video ffmpeg` and of the alias subcommands, and a new file of a
 *  `video ffmpeg` run that moves into `/work`): the history is the text of
 *  the conversation as it was. */
export function isConversationHistoryPath(virtual: string): boolean {
  return virtual.startsWith(`${WORK_VIRTUAL_ROOT}/`) && isInConversationHistory(virtual.slice(WORK_VIRTUAL_ROOT.length + 1))
}

/** What the folder of the conversation history holds, for the texts that
 *  refuse a change there. */
export const CONVERSATION_HISTORY_HOLDS = `${CONVERSATION_HISTORY_VIRTUAL_FOLDER}/ holds the conversation history from before each compaction`

/** What the code of a run reads of the conversation history, for the
 *  `dez.workFolder` texts of the tools that run code (`js_eval`, `apps
 *  invoke`). The OS rule of a run lets code change the history, so only
 *  this text asks it not to. */
export const CONVERSATION_HISTORY_CODE_TEXT = `Its folder \`${CONVERSATION_HISTORY_FOLDER}/\` holds the conversation history from before each compaction: read it, but change nothing there.`

/** How a model reads a file that a tool wrote into the work folder, for
 *  the texts of the tools that write one. This module imports nothing, so
 *  the alias subcommands of the `audio` and the `video` tools take it too
 *  (appAliases.ts). */
export const WORK_FILE_READ_TEXT = 'Read the file with apps read, or with code (js_eval, a script app) in `dez.workFolder`.'

// A conversation id that can name a folder: the characters of the stem of
// a conversation file (`CONVERSATION_FILE_STEM`, persistence/index.ts), and
// not empty. Dez makes each id with `crypto.randomUUID()`; only a hand
// edit of app_state.json gives a tab another id.
const WORK_FOLDER_NAME = /^[A-Za-z0-9_-]+$/

/** The path from the app root of the work folder of the conversation
 *  `conversationId`; null for an id that can name no folder, whose
 *  conversation has none. */
export function conversationWorkFolder(conversationId: string): string | null {
  return WORK_FOLDER_NAME.test(conversationId) ? `${CONVERSATION_WORK_ROOT}/${conversationId}` : null
}
