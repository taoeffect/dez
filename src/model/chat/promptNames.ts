// The one rule of a prompt name: only letters and digits of any language,
// `-`, `_`, and `.`. A name goes into a conversation file as the attribute
// of `<dez:prompt name="…">` with no escape (conversationFormat.ts), so a `"`
// would cut it, and a sentinel of the editor would reach the disk. The
// prompt manager refuses a name that breaks the rule; the readers of
// `prompts.json`, of a conversation file, and of a paste take the bad
// characters out.
//
// The marks (`\p{M}`) count as parts of letters: the vowel signs of
// Devanagari or Thai, for example, are marks, and a name in those languages
// needs them.
const PROMPT_NAME_CHARS = String.raw`\p{L}\p{M}\p{N}_.\-`
const PROMPT_NAME = new RegExp(`^[${PROMPT_NAME_CHARS}]+$`, 'u')
const NOT_PROMPT_NAME_CHAR = new RegExp(`[^${PROMPT_NAME_CHARS}]`, 'gu')

/** The text of the prompt manager for a name that breaks the rule. */
export const PROMPT_NAME_RULE_TEXT = 'Name can contain only letters and digits (of any language), "-", "_", and ".".'

export function isPromptName(name: string): boolean {
  return PROMPT_NAME.test(name)
}

/** `name` with each character that breaks the rule taken out. The result can
 *  be empty; a pill with an empty name shows as `[prompt]`. */
export function cleanPromptName(name: string): string {
  return name.replace(NOT_PROMPT_NAME_CHAR, '')
}
