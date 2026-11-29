import type { JsonObject } from '../../utils/json'
import { seriesText } from '../../utils/seriesText'
import type { ModelRef } from '../chat/types'
import { invokeLabel } from './appInvoke'
import { isAppName } from './appManifest'
import { APPS_INVOKE, APPS_TOOL, APPS_TOOL_DEFINITION } from './appsTool'
import { ASSET_INFO_TOOL } from './assetInfo'
import { ASSET_VIEW_TOOL } from './assetView'
import { AUDIO_TOOL_DEFINITION } from './audioTool'
import { CONVERSATION_INFO_TOOL } from './conversationInfo'
import { IMAGE_TOOL_DEFINITION } from './imageTool'
import { isIntermediate, JOB_CANCEL_TOOL, JOB_INSPECT_TOOL, jobCallLabel, JOBS_LIST_TOOL, JOBS_WAIT_TOOL, type AwaitedJob } from './jobs'
import { JS_EVAL_TOOL } from './jsEval'
import { MODEL_INFO_TOOL } from './modelInfo'
import { invocationLabel, MODEL_INVOKE_TOOL } from './modelInvoke'
import { MODEL_LIST_TOOL } from './modelList'
import { parseSubcommandCall, type SubcommandCall, type SubcommandTool } from './subcommands'
import { ToolError, type SubcommandParameter, type ToolArguments, type ToolDefinition } from './types'
import { VIDEO_TOOL, VIDEO_TOOL_DEFINITION, videoCallLabel } from './videoTool'

/** Every Dez tool, in the order that requests and the system prompt list
 *  them. Keep related tools together, in logical groups: the models, the
 *  media tools, the assets and the conversation, the code (the code runs
 *  and the apps), the jobs. A new tool goes into its group, not at the end.
 *  A new order changes the bytes of the tools array (the provider's prompt
 *  cache) only between releases of Dez; in one release the array stays the
 *  same bytes. */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  MODEL_LIST_TOOL,
  MODEL_INFO_TOOL,
  MODEL_INVOKE_TOOL,

  AUDIO_TOOL_DEFINITION,
  IMAGE_TOOL_DEFINITION,
  VIDEO_TOOL_DEFINITION,

  ASSET_INFO_TOOL,
  ASSET_VIEW_TOOL,
  CONVERSATION_INFO_TOOL,

  JS_EVAL_TOOL,
  APPS_TOOL_DEFINITION,

  JOBS_WAIT_TOOL,
  JOBS_LIST_TOOL,
  JOB_INSPECT_TOOL,
  JOB_CANCEL_TOOL,
]

/** The Dez tool with this name; undefined when no Dez tool has it. */
export function toolDefinition(name: string): ToolDefinition | undefined {
  return TOOL_DEFINITIONS.find((tool) => tool.name === name)
}

// The subcommand that a call of the subcommand tool `tool` runs, with its
// own arguments; null for a call that Dez refuses or that asks for a help
// text.
function runCall<P extends SubcommandParameter>(tool: SubcommandTool<P>, args: ToolArguments): Extract<SubcommandCall<P>, { kind: 'run' }> | null {
  try {
    const call = parseSubcommandCall(tool, args)
    return call.kind === 'run' ? call : null
  } catch (error) {
    if (error instanceof ToolError) return null
    throw error
  }
}

// The subcommand tools with a subcommand whose job makes images or clips,
// and that takes `INTERMEDIATE_PARAMETER`.
const HIDING_SUBCOMMAND_TOOLS: readonly SubcommandTool<SubcommandParameter>[] = [VIDEO_TOOL, APPS_TOOL]

/** Whether a call, as its tool block holds it (`name` and `args`), asks
 *  Dez to hide the images and clips that its job makes
 *  (`INTERMEDIATE_PARAMETER`, jobs.ts). The flag is an argument of
 *  `model_invoke`, and a parameter of the subcommands that make files
 *  (those of `video`, and `apps invoke`), in the `parameters` text, where
 *  their runners read it. False for the call of any other tool, and for a
 *  call of a subcommand tool that Dez refuses or that asks for a help
 *  text. */
export function isIntermediateCall(name: string, args: ToolArguments): boolean {
  if (name === MODEL_INVOKE_TOOL.name) return isIntermediate(args)
  const tool = HIDING_SUBCOMMAND_TOOLS.find((candidate) => candidate.name === name)
  const call = tool ? runCall(tool, args) : null
  return call !== null && isIntermediate(call.arguments)
}

/** The label of a call, as its tool block holds it (`name` and `args`):
 *  the start of the argument that tells most what the call asks for. It is
 *  the label of the call's job (`JobCall.label`) for a tool that starts
 *  jobs, so that a later text that names the call (`asset_info`) matches
 *  the `jobs_wait` result. A call of a subcommand tool gets its subcommand
 *  and its parameters; a call of any other tool has no label (blank). */
export function callLabel(name: string, args: ToolArguments): string {
  if (name === MODEL_INVOKE_TOOL.name) return invocationLabel(args)
  if (name === VIDEO_TOOL.name) {
    const call = runCall(VIDEO_TOOL, args)
    if (call !== null) return videoCallLabel(call.name, call.arguments)
  }
  if (name === APPS_TOOL.name) {
    const call = runCall(APPS_TOOL, args)
    if (call?.name === APPS_INVOKE) return invokeLabel(call.arguments)
  }
  return typeof args.command === 'string' ? jobCallLabel(`${args.command} ${String(args.parameters ?? '')}`) : ''
}

// The most names that `awaitedJobsText` shows: the jobs of the other names
// are only a count.
const MAX_AWAITED_NAMES = 3

// The name of a job in `awaitedJobsText`, from its call: a `model_invoke`
// job by the model that it calls (`modelName`), a `video` job by its
// subcommand and an `apps invoke` job by its app, which start its label
// (`callLabel`). Any other job, and a label of no such form (the record of
// a job of an older Dez), by its tool.
function awaitedJobName({ tool, label, model }: AwaitedJob, modelName: (model: ModelRef) => string): string {
  const [first = '', second = ''] = label.split(' ')
  if (tool === MODEL_INVOKE_TOOL.name && model) return `${tool} to ${modelName(model)}`
  if (tool === VIDEO_TOOL.name && VIDEO_TOOL.subcommands.some((subcommand) => subcommand.name === first)) return first
  if (tool === APPS_TOOL.name && first === APPS_INVOKE && isAppName(second)) return `app ${second}`
  return tool
}

/** What the chip of a `jobs_wait` call tells while the call waits: the
 *  jobs that it waits on, in the order of their starts, as in `waiting on
 *  model_invoke to FLUX.2 Pro ×3 and ffmpeg`. The jobs of one name
 *  (`awaitedJobName`) are one entry, with their count when more than one.
 *  After `MAX_AWAITED_NAMES` entries, the jobs of the other names are a
 *  count (`and 4 more`). `modelName` gives the name of a model that the
 *  user reads. Blank for no job. */
export function awaitedJobsText(jobs: readonly AwaitedJob[], modelName: (model: ModelRef) => string): string {
  const counts = new Map<string, number>()
  for (const job of jobs) {
    const name = awaitedJobName(job, modelName)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  if (counts.size === 0) return ''
  const entries = [...counts]
  const shown = entries.slice(0, MAX_AWAITED_NAMES).map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
  const more = entries.slice(MAX_AWAITED_NAMES).reduce((sum, [, count]) => sum + count, 0)
  return `waiting on ${seriesText(more > 0 ? [...shown, `${more} more`] : shown, 'and')}`
}

/** The error result of a call to a tool that Dez does not have. */
export function unknownToolText(name: string): string {
  const names = TOOL_DEFINITIONS.map((tool) => tool.name).join(', ')
  return `Dez has no tool named ${JSON.stringify(name)}. Call only the Dez tools, by their exact names: ${names}.`
}

/** The error result of a tool whose code threw an error that Dez did not
 *  expect. It leaves out the error's text, which can hold a local path: the
 *  result goes to the chat provider. The log has it. */
export function unexpectedToolErrorText(name: string): string {
  return `Dez hit an error that it did not expect while it ran ${name}. This is not a fault of the call. `
    + 'Tell the user that the tool failed (Help › Developer Console shows the error), and do not call it again with the same arguments.'
}

/** The JSON schema of a tool's arguments: the OpenAI-format `parameters` and
 *  the Anthropic-format `input_schema`. It comes from the static definition
 *  with a fixed key order, so the tools array is the same bytes in every
 *  request and stays in the provider's prompt cache.
 *
 *  `required` is left out when it would be empty (older JSON Schema drafts
 *  need at least one item). `additionalProperties: false` is left out too:
 *  some servers that translate schemas for other model families refuse it,
 *  and `parseToolArguments` (arguments.ts) refuses unknown keys anyway. */
export function toolJsonSchema(definition: ToolDefinition): JsonObject {
  const properties = Object.fromEntries(definition.parameters.map((parameter) => [
    parameter.name,
    { type: parameter.type, description: parameter.description },
  ]))
  const required = definition.parameters.filter((parameter) => parameter.required).map((parameter) => parameter.name)
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) }
}
