import { cleanPromptName, isPromptName } from '../chat/promptNames'
import type { PromptData } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePrompt(value: unknown): PromptData | null {
  if (!isRecord(value)) return null
  if (
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.content !== 'string'
  ) return null
  return {
    id: value.id,
    name: value.name,
    content: value.content,
  }
}

export function parsePromptsJson(content: string): PromptData[] {
  try {
    const parsed = JSON.parse(content) as unknown
    if (!Array.isArray(parsed)) return []
    return withRuleNames(parsed.map(parsePrompt).filter((prompt): prompt is PromptData => prompt !== null))
  } catch {
    return []
  }
}

// A hand-edited file, or one of an older Dez, can hold a name that breaks
// the prompt name rule (promptNames.ts): it loses its bad characters. A
// cleaned name that is then empty, or that another prompt has, gets a
// number. A name that keeps the rule never changes, also when another
// prompt has the same name: the prompt manager refuses that name at the
// next save of either prompt.
function withRuleNames(prompts: PromptData[]): PromptData[] {
  const taken = new Set(prompts.map((prompt) => prompt.name).filter(isPromptName))
  return prompts.map((prompt) => {
    if (isPromptName(prompt.name)) return prompt
    const name = freeName(cleanPromptName(prompt.name), taken)
    taken.add(name)
    return { ...prompt, name }
  })
}

function freeName(name: string, taken: Set<string>): string {
  const stem = name || 'prompt'
  if (!taken.has(stem)) return stem
  for (let number = 2; ; number++) {
    const candidate = `${stem}-${number}`
    if (!taken.has(candidate)) return candidate
  }
}

export function serializePromptsJson(prompts: PromptData[]): string {
  return JSON.stringify(prompts, null, 2)
}
