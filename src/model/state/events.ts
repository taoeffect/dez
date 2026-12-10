/** The `okTurtles.events` event of each save of a conversation file that
 *  had a text to write (`writeConversationFile`, src/model/state/index.ts),
 *  with the arguments `(conversationId, title, error)`; `error` is null
 *  when the save worked. Two paths save: `dez.model/tabs/save`, and the
 *  save that a change of the record of the open jobs waits for
 *  (`holdJobRecordUntilSaved`). Neither rejects, so this is how the user
 *  learns of a failed save (`src/controller/tabs.ts`). */
export const CONVERSATION_SAVE_EVENT = 'dez.model.conversation-save'
