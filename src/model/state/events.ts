/** The `okTurtles.events` event of each save of a conversation file
 *  (`dez.model/tabs/save`) that had a text to write, with the arguments
 *  `(conversationId, title, error)`; `error` is null when the save worked.
 *  The save itself never rejects, so this is how the user learns of a
 *  failed one (`src/controller/tabs.ts`). */
export const CONVERSATION_SAVE_EVENT = 'dez.model.conversation-save'
