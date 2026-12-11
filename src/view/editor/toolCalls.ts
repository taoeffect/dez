import sbp from '@sbp/sbp'
import { Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { createApp, h, shallowRef, type App, type ShallowRef } from 'vue'
import { earlierReplyJob } from '../../model/chat/assetModels'
import type { BridgedCalls, BridgedCallStatus } from '../../model/chat/bridgedCalls'
import { findJobResults, type BlockJobResult, type ChipSection, type HiddenAsset } from '../../model/chat/hiddenAssets'
import type { FontTagData } from '../../model/chat/fontTags'
import type { MediaTagData } from '../../model/chat/mediaTags'
import { parseModelRefKey } from '../../model/chat/modelRef'
import type { ShownPicture } from '../../model/chat/shownPictures'
import { EMPTY_TOOL_RESULT, INTERRUPTED_TOOL_RESULT, type ToolBlock } from '../../model/chat/toolBlocks'
import { MODEL_OUTPUT_IDS, effectiveOutputs, type ModelOutput } from '../../model/modelOutputs'
import { isRecord } from '../../model/providers/modelParsing'
import type { ModelDisplayNames, ModelInfo } from '../../model/providers/types'
import { isRoundLimitResult } from '../../model/streams/toolRound'
import type { LiveTimes } from '../../model/streams/types'
import { blockJobStarts, INTERMEDIATE_PARAMETER, jobOwnText, jobResultParts, NO_JOB_OUTPUT_TEXT, ownJobId, type JobAssetKind, type JobResult, type JobResultStatus } from '../../model/tools/jobs'
import { JS_EVAL_CODE_PARAMETER, JS_EVAL_TOOL } from '../../model/tools/jsEval'
import { awaitedJobsText, isIntermediateCall, toolDefinition } from '../../model/tools/registry'
import type { ToolArguments, ToolArgumentValue } from '../../model/tools/types'
import { countOf } from '../../utils/countText'
import { longDuration, shortDuration } from '../../utils/durationText'
import { sameItems } from '../../utils/sameItems'
import { assetIcon } from '../assetIcons'
import { assetModelLabel } from '../assetModelLabel'
import { modelLabel, sameModelFacts, type ModelFacts } from '../modelLabel'
import { measureLineHeights } from '../thread/editorMeasure'
import { modelDisplayNames, streamingSectionField } from '../thread/modelChip'
import AssetList from './AssetList.vue'
import { compactionBlockEnd } from './compactionBlock'
import type { AssetPlace } from './drawnAssets'
import { chipSections, eyeIcon, hiddenAssets, hiddenAssetsOfChips, hiddenLineStarts, type HiddenDocAsset } from './hiddenAssets'
import { createFontCard, fontTagData, sameFontFacts } from './fonts'
import { createImage, createShownPicture, updateImageModel, type PictureChip } from './images'
import { assetModelsChanged, lineBlocks, sectionRolesChanged } from './lineBlocks'
import { awaitedJobs, callPhase, callTime, drawTime, endedJobMs, jobRunTime, liveTimes, readJobRuns, readLiveTimes, shownTime, timeWords, type CallPhase, type JobRuns, type ShownTime } from './liveTimes'
import { createPlayer, destroyPlayer, isInSelectableTooltip, samePlayerFacts, updatePlayer } from './media'
import { MENTION_CLASS } from './mentions'
import type { DocRange } from './pendingRanges'
import { sectionSpansField } from './sectionSpans'
import { ROUND_STROKE, svgIcon } from './svgIcon'

// The editor shows each `<dez:tool>` block of an agent section
// (`src/model/chat/toolBlocks.ts`) as a quiet one-line chip: a disclosure
// triangle, a wrench, the tool name, a short form of its arguments, and
// the time of a call that runs or ran a second or more (`liveTimes.ts`).
// The chip of a call that started a job of its own (`OwnJob`) shows the
// time of that job in place of the call's time, as the job is what takes
// long: it counts with a spinner while the job runs, also after the reply
// ended, and a job that failed or timed out says so (`renderJobParts`).
// While a `jobs_wait` call sleeps, its chip names the jobs that it waits on
// in place of its arguments (`awaitedJobs`, `liveTimes.ts`). A call to
// a tool that Dez does not have says so before the name, with no
// short form (`UNRECOGNIZED_TOOL_TEXT`). A click on the chip, or Enter or
// Space while it has the focus, opens a panel under it with the parameters,
// the result, and the pictures that the call showed its model, each with
// the toolbar of an image (`createShownPicture`). The texts of
// the panel (each parameter value, the result) are read-only fields: the
// user can select and copy them, but not edit them. The block's text stays
// in the doc as it is: the chip only hides it.
//
// The panel of a `js_eval` call shows its code in a field of its own, and
// after the result the tool calls that the code made (`BridgedCalls`),
// which show nowhere else.
//
// The panel of a call that started jobs shows the results that later
// `jobs_wait` blocks gave (`RenderedToolCall.jobResults`). There each
// `@id` of an asset that the reply took from a job is a mention chip while
// the editor draws the asset (`panelMentionRule`): a press goes to the
// asset, and a rest of the pointer shows it in a box, as for a mention in
// the text.
//
// The chip of an intermediate call (`IntermediateCall`) also has an eye, a
// symbol for the type of what the call made, and a label; its panel shows
// what the call hides: its images and clips (hiddenAssets.ts), or its text.
//
// The compaction chips (compactionChip.ts) are chips of the same look, and
// use the exported builders of this file.

/** How a chip shows its call. `running`: a reply runs the tool now.
 *  `interrupted`: a `running` block that no reply runs (the app stopped
 *  while the tool ran); requests send it as an error. `notRun`: a call
 *  of a saved conversation that the round limit of an older Dez stopped
 *  (`isRoundLimitResult`; Dez has no such limit now). Its block is an
 *  error block, which requests send as one, but nothing failed, so the
 *  chip does not say so. */
export type ToolCallState = 'success' | 'error' | 'running' | 'interrupted' | 'notRun'

function toolCallState(block: ToolBlock, streaming: boolean): ToolCallState {
  if (block.status === 'running') return streaming ? 'running' : 'interrupted'
  return block.status === 'error' && isRoundLimitResult(block.result) ? 'notRun' : block.status
}

/** A hidden asset as the panel of its chip draws it, with no doc offsets:
 *  what `createImage`, `createPlayer`, or `createFontCard` takes. A clip
 *  has `linkedSrc`, which tells its player whether a linked file counts
 *  where its tag is (an image's `linked` tells that already). `model` is
 *  the facts of the model that made the asset (`assetModelLabel`); a font
 *  has none, as the user gives every font. Only the assets chip of a
 *  compaction shows a font: no job makes one. An image has the job of an
 *  earlier reply that made it (`earlierJob`); a clip has it in its tag. */
export type PanelAsset =
  | { kind: 'image', path: string, id: string | null, linked: boolean, model: ModelFacts | null, earlierJob: string | null }
  | { kind: 'clip', tag: MediaTagData, linkedSrc: boolean, model: ModelFacts | null }
  | { kind: 'font', tag: FontTagData }

/** The hidden asset `asset` as a panel draws it; `linkedSrc` tells whether
 *  a linked `src` of a clip counts where its tag is, and `names` are the
 *  names of the models. Without the offsets, which every token before it
 *  changes. */
export function panelAsset(asset: HiddenDocAsset, linkedSrc: boolean, names: ModelDisplayNames): PanelAsset {
  if (asset.kind === 'font') return { kind: 'font', tag: fontTagData(asset.tag) }
  const model = assetModelLabel(asset.model, names)
  if (asset.kind === 'image') return { kind: 'image', path: asset.image.path, id: asset.image.id, linked: asset.image.linked, model, earlierJob: earlierReplyJob(asset.image) }
  const { kind, id, type, src, url, expires, fetchUrl, fetchExpires, other } = asset.tag
  return { kind: 'clip', tag: { kind, id, type, src, url, expires, fetchUrl, fetchExpires, other }, linkedSrc, model }
}

/** Whether a panel draws `a` and `b` as the same asset in the same way:
 *  every field of an image (`ImageWidget.eq`), for a clip what its player
 *  shows (`samePlayerFacts`, the rule of a player in the text), and for a
 *  font what its card shows (`sameFontFacts`). Of the `other` attributes of
 *  a clip tag, the player reads only the model mark, which is in `model`,
 *  and the mark of an earlier reply. */
export function samePanelAsset(a: PanelAsset, b: PanelAsset): boolean {
  if (a.kind === 'image') {
    return b.kind === 'image' && a.path === b.path && a.id === b.id && a.linked === b.linked && sameModelFacts(a.model, b.model) && a.earlierJob === b.earlierJob
  }
  if (a.kind === 'font') return b.kind === 'font' && sameFontFacts(a.tag, b.tag)
  return b.kind === 'clip' && samePlayerFacts(a, b)
}

/** What the chip of an intermediate call shows on top of the parts of
 *  every chip. A call is intermediate when it asks to hide what its job
 *  makes (`isIntermediateCall`: `is_intermediate` of `model_invoke`, of
 *  a `video` subcommand, or of `apps invoke`), and it runs or started a
 *  job; or when it owns a
 *  hidden asset, as a `js_eval` call does for a job that a tool call of
 *  its code started. A call that failed before it started a job is a
 *  failed call as any other. The assets and the result of its job can be
 *  in a later agent section than the chip: a later reply can take over the
 *  jobs of a reply that stopped. */
export interface IntermediateCall {
  /** The Dez jobs that the call started (`blockJobStarts`): its own job,
   *  or the jobs of the tool calls of its code. None while the call
   *  runs. */
  jobIds: readonly string[]
  /** The images and clips of those jobs that the chip hides, in doc
   *  order: the hidden assets that it owns (`ownedBy`, by the rule of
   *  `findHiddenAssets`). */
  assets: readonly PanelAsset[]
  /** The text that the job of the call made, when that is all it made: it
   *  is in the result of a `jobs_wait` block (`status`), which few users
   *  open. Blank for a call with assets, and for a job that did not
   *  finish. */
  text: string
  /** The status of the result of the job of the call, in a `jobs_wait`
   *  block of the chip's section or of a later one (`findJobResults`); for
   *  a call that started more than one job, of the first one in start
   *  order that has a result. Null while no block has one (the job runs,
   *  its replies ended first, or it was cancelled). */
  status: JobResultStatus | null
}

/** A block that the editor shows as a chip; `from` and `to` are doc
 *  offsets. */
export interface RenderedToolCall extends ToolBlock {
  state: ToolCallState
  /** The doc text of the block. Each other part that the block gives the
   *  call is read from this text alone (`readBlock`, toolBlocks.ts), so
   *  two calls with the same source have the same parts (`sameCall`). */
  source: string
  /** Null for a call that is not intermediate. */
  intermediate: IntermediateCall | null
  /** Null for a call that started no job of its own. */
  ownJob: OwnJob | null
  /** The results of the jobs that the call started, in start order, from
   *  the `jobs_wait` blocks of its section and of later ones
   *  (`findJobResults`). The open panel shows them under the result of
   *  the call. An intermediate call gets only the results of the jobs that
   *  did not finish: its own part shows what a finished job made, and the
   *  error of the others shows only here. */
  jobResults: readonly BlockJobResult[]
  /** The chip's short form of the arguments (`toolCallSummaries`). */
  summary: string
}

/** The job that a call itself started (`ownJobId`): the job of a
 *  `model_invoke`, `video`, or `apps invoke` call, or of a `js_eval` call
 *  whose code ran past its wait. `status` and `durationMs` are those of its
 *  result in a `jobs_wait` block of the chip's section or of a later one
 *  (`findJobResults`): null while no block has one, and the time also for
 *  a result that does not tell it. */
export interface OwnJob {
  id: string
  status: JobResultStatus | null
  durationMs: number | null
}

/** How the editor spaces the lines of the chips. The text of a reply has
 *  no blank line between its text and a group of calls, and one blank line
 *  between two groups with no text between them (`toolGroupAppendText` in
 *  toolRound.ts). That text must stay as it is: `agentRounds` (messages.ts)
 *  reads the rounds of a reply from it, and the bytes of every later
 *  request. So the look is made here, with no text change: chips that
 *  follow each other are always close together, and a chip is as far from
 *  content with no blank line between them as with one. Content is a line
 *  of the same section that is not blank and not a chip (text, an image, a
 *  player); the start and the end of a section are not content. A hidden
 *  asset (hiddenAssets.ts) and the compaction block (compactionBlock.ts)
 *  are no content: they are out of view, so their lines count as blank
 *  lines. Positions are doc offsets, in doc order. */
interface ChipSpacing {
  /** The start of each blank line between two chips. Such a line takes no
   *  height (`collapsedLines`). */
  gapLines: number[]
  /** The start of each chip whose line above is content. The chip's line
   *  gets the height of one blank line as space there. */
  contentAbove: number[]
  /** As `contentAbove`, for the line below. */
  contentBelow: number[]
}

interface ToolCallDecorations {
  /** In doc order. */
  calls: readonly RenderedToolCall[]
  chips: DecorationSet
  /** The space of the chips next to content (`ChipSpacing`). */
  space: DecorationSet
  /** The start of each line that takes no height, in doc order: the blank
   *  lines between chips (`ChipSpacing.gapLines`), and the lines that the
   *  hidden assets take out of view (`hiddenLineStarts`). */
  noHeightLines: readonly number[]
  /** A line of no height at each of `noHeightLines`. */
  collapsed: DecorationSet
}

/** The longest text of one argument value that a chip shows, in
 *  characters, `…` included. */
const SUMMARY_PART_MAX_CHARS = 40

/** A text value that starts with at least this many characters of the
 *  same argument of another call shows from the word where the two differ
 *  (`toolCallSummaries`). */
const SHARED_START_MIN_CHARS = 20

/** What a chip says before the name of a tool that Dez does not have: an
 *  old tool that this Dez no longer has (such as `crop_scale_image`), or a
 *  name that a model made up, whose call `checkToolCalls` (toolRound.ts)
 *  refused. Requests still send such a call and its result as they are. */
const UNRECOGNIZED_TOOL_TEXT = 'old/unrecognized tool:'

function isUnrecognizedTool(name: string): boolean {
  return toolDefinition(name) === undefined
}

/** The arguments of a call as its chip shows them, in their order, each
 *  text on one line. A call of a subcommand tool (`video`, `image`,
 *  `audio`: a `command` text and its `parameters` as the text of a JSON
 *  object) gives the subcommand, then the entries of that object, or the
 *  text when it is no JSON object. `is_intermediate` is left out: the
 *  chip's intermediate part tells it. */
function summaryEntries(args: ToolArguments): { command: string | null, entries: Map<string, unknown> } {
  let command: string | null = null
  let entries: [string, unknown][] = Object.entries(args)
  if (typeof args.command === 'string') {
    const { command: subcommand, parameters, ...rest } = args
    let parsed: unknown = parameters
    if (typeof parameters === 'string') {
      try {
        parsed = JSON.parse(parameters)
      } catch {
        // A text that is no JSON shows as a text.
      }
    }
    command = subcommand.trim()
    entries = [...(isRecord(parsed) ? Object.entries(parsed) : parsed === undefined ? [] : [['parameters', parsed] as [string, unknown]]), ...Object.entries(rest)]
  }
  return {
    command,
    entries: new Map(entries
      .filter(([key]) => key !== INTERMEDIATE_PARAMETER.name)
      .map(([key, value]) => [key, typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value])),
  }
}

// `text` cut with `…` past `SUMMARY_PART_MAX_CHARS`.
function cutText(text: string): string {
  const chars = [...text]
  return chars.length > SUMMARY_PART_MAX_CHARS ? `${chars.slice(0, SUMMARY_PART_MAX_CHARS - 1).join('').trimEnd()}…` : text
}

// The start of the text `text` as a chip shows it: 0, or, when `text`
// starts with `SHARED_START_MIN_CHARS` or more characters of another text
// of `others` that is not the same, the start of the word where the two
// differ.
function distinctStart(text: string, others: readonly string[]): number {
  let shared = 0
  for (const other of others) {
    if (other === text) continue
    let length = 0
    while (length < text.length && length < other.length && text[length] === other[length]) length++
    shared = Math.max(shared, length)
  }
  return shared < SHARED_START_MIN_CHARS ? 0 : text.lastIndexOf(' ', shared - 1) + 1
}

/** The chip's short form of the arguments of each call of `calls` (the
 *  calls of one section, in doc order). The parts of a call's arguments
 *  go in their order (see `summaryEntries`), with one space between two
 *  parts: a text in quotes, cut with `…` past `SUMMARY_PART_MAX_CHARS`; a
 *  number as `name=value`; a `true` switch as its name; a subcommand as a
 *  bare word. A blank text and a `false` switch are left out. '' for a
 *  call with no arguments. A call to a tool that Dez does not have gets
 *  '' too: its chip text is long already, and its arguments follow no Dez
 *  schema (the panel shows them all).
 *
 *  The calls of a reply often differ only late in a long text: six
 *  prompts that start with the same sentence. So a text that starts with
 *  a long part of the same argument of another call of the same tool
 *  shows from the word where the two differ, after a `…`, and the chips
 *  tell the calls apart. */
export function toolCallSummaries(calls: readonly Pick<ToolBlock, 'name' | 'arguments'>[]): string[] {
  const shown = calls.map((call) => summaryEntries(call.arguments))
  return calls.map((call, index) => {
    if (isUnrecognizedTool(call.name)) return ''
    const { command, entries } = shown[index]
    const others = shown.filter((_, other) => other !== index && calls[other].name === call.name)
    const parts = command ? [command] : []
    for (const [key, value] of entries) {
      if (typeof value === 'string') {
        if (value === '') continue
        const start = distinctStart(value, others.flatMap((other) => {
          const otherValue = other.entries.get(key)
          return typeof otherValue === 'string' ? [otherValue] : []
        }))
        parts.push(`"${cutText(start === 0 ? value : `…${value.slice(start)}`)}"`)
      } else if (typeof value === 'number') {
        parts.push(`${key}=${value}`)
      } else if (value === true) {
        parts.push(key)
      } else if (value !== false && value !== undefined) {
        parts.push(cutText(JSON.stringify(value)))
      }
    }
    return parts.join(' ')
  })
}

const WHITE_SPACE_RUN = /\s*/y

/** Whether `text` holds only white space from `from` to `to`. Sentinels
 *  (section separators, pill markers) are no white space. */
function isBlank(text: string, from: number, to: number): boolean {
  WHITE_SPACE_RUN.lastIndex = from
  WHITE_SPACE_RUN.test(text)
  return WHITE_SPACE_RUN.lastIndex >= to
}

/** Whether the line above the chip `chip` of `text` is not blank. A chip
 *  starts at a line start, so the line above ends one char before it. */
function hasTextAbove(text: string, chip: DocRange): boolean {
  if (chip.from === 0) return false
  const lineEnd = chip.from - 1
  return !isBlank(text, lineEnd === 0 ? 0 : text.lastIndexOf('\n', lineEnd - 1) + 1, lineEnd)
}

/** Whether the line below the chip `chip` of `text` is not blank. A chip
 *  ends at a line end. */
function hasTextBelow(text: string, chip: DocRange): boolean {
  if (chip.to === text.length) return false
  const lineEnd = text.indexOf('\n', chip.to + 1)
  return !isBlank(text, chip.to + 1, lineEnd < 0 ? text.length : lineEnd)
}

/** Adds the spacing of one section to `spacing`. `chips` are the chips of
 *  the section in order, as ranges in its `text`, which starts at `offset`
 *  in the doc. */
function addSectionSpacing(spacing: ChipSpacing, text: string, offset: number, chips: readonly DocRange[]): void {
  chips.forEach((chip, index) => {
    const previous: DocRange | undefined = chips[index - 1]
    // Only line breaks and blank lines are between the two chips: each
    // line between them is a gap line. Chips of one group have none.
    if (previous && isBlank(text, previous.to, chip.from)) {
      for (let line = previous.to + 1; line < chip.from; line = text.indexOf('\n', line) + 1) spacing.gapLines.push(offset + line)
      return
    }
    if (previous && hasTextBelow(text, previous)) spacing.contentBelow.push(offset + previous.from)
    if (hasTextAbove(text, chip)) spacing.contentAbove.push(offset + chip.from)
  })
  const last = chips.at(-1)
  if (last && hasTextBelow(text, last)) spacing.contentBelow.push(offset + last.from)
}

// What the chip of a call takes from its section alone: the same for each
// state that has the section (`ChipSection`).
interface CallParts {
  /** `RenderedToolCall.summary`. */
  summary: string
  /** `RenderedToolCall.source`. */
  source: string
  /** `IntermediateCall.jobIds`. */
  jobIds: readonly string[]
  /** `OwnJob.id`. */
  ownJobId: string | null
  /** Whether the call asks to hide what its job makes
   *  (`isIntermediateCall`), for a call that can be intermediate: its
   *  block runs, or it started a job. */
  asksToHide: boolean
}

const callPartsBySection = new WeakMap<ChipSection, readonly CallParts[]>()

// The `CallParts` of each block of `section`. Kept by the object of the
// section, so that a doc change reads only the calls of the sections that
// it changed.
function sectionCallParts(section: ChipSection): readonly CallParts[] {
  let parts = callPartsBySection.get(section)
  if (!parts) {
    const summaries = toolCallSummaries(section.blocks)
    parts = section.blocks.map((block, index) => {
      const jobIds = blockJobStarts(block).map((start) => start.id)
      return {
        summary: summaries[index],
        source: section.text.slice(block.from, block.to),
        jobIds,
        ownJobId: ownJobId(block),
        asksToHide: (block.status === 'running' || jobIds.length > 0) && isIntermediateCall(block.name, block.arguments),
      }
    })
    callPartsBySection.set(section, parts)
  }
  return parts
}

const NO_HIDDEN_ASSETS: readonly HiddenDocAsset[] = []
const NO_JOB_RESULTS: readonly BlockJobResult[] = []

/** What the chip of `call` shows as an intermediate call, or null
 *  (`IntermediateCall`). `parts` are the `CallParts` of the call,
 *  `ofCall` the hidden assets of the doc whose owner names the call,
 *  `result` the first result of the jobs that the call started, in start
 *  order (`findJobResults`), and `names` the names of the models. */
function intermediateCall(call: ToolBlock, state: ToolCallState, { jobIds, asksToHide }: CallParts, ofCall: readonly HiddenDocAsset[], result: JobResult | null, names: ModelDisplayNames): IntermediateCall | null {
  const assets = ofCall.filter((asset) => ownedBy(asset, { kind: 'call', callId: call.id, jobIds }))
  const asked = (state === 'running' || jobIds.length > 0) && asksToHide
  if (assets.length === 0 && !asked) return null
  const text = result?.status === 'finished' && assets.length === 0 ? jobOwnText(result.text) : ''
  return {
    jobIds,
    // A job's assets are in agent sections only, where no linked file
    // counts.
    assets: assets.map((asset) => panelAsset(asset, false, names)),
    text: text.trim() === '' ? '' : text,
    status: result?.status ?? null,
  }
}

/** The blocks that the editor shows as chips, in doc order, and the spacing
 *  of their lines. Each agent section is read on its own: the recognizer
 *  stops only at the next `dez:` tag, so an opening line in one section
 *  could pair with a closing line in a later one. Left as text: blocks in
 *  user sections (plain text there), and blocks that hold a sentinel
 *  (`chipBlocks`). Not drawn at all: blocks that start before `blockEnd`,
 *  in the compaction block (compactionBlock.ts). A `running` block runs
 *  only in the section that the active tab's stream writes into. `hidden`
 *  are the hidden assets of the doc, with doc offsets. A chip gets the
 *  hidden assets that it owns, and the result of its job, from any later
 *  agent section too (`intermediateCall`).
 *
 *  This runs on every doc change. What a section alone tells is kept
 *  (`chipSections`, `sectionCallParts`, `findJobResults`), so a change
 *  reads only the text of its own section again. The parts that need more
 *  than one section, or the place of a section in the doc, are made again
 *  for each chip. */
function findRenderedToolCalls(state: EditorState, streamingSectionId: string | null, hidden: readonly HiddenDocAsset[], blockEnd: number, names: ModelDisplayNames): { calls: RenderedToolCall[], spacing: ChipSpacing } {
  const calls: RenderedToolCall[] = []
  const spacing: ChipSpacing = { gapLines: [], contentAbove: [], contentBelow: [] }
  const sections = chipSections(state)
  // Most docs have no chip. A user section has no blocks.
  if (!sections.some(({ chipSection }) => chipSection.blocks.length > 0)) return { calls, spacing }
  const results = findJobResults(sections.map(({ chipSection }) => chipSection))
  // The hidden assets that chips of calls own, in doc order, by the id of
  // the call that their owner names.
  const ofCalls = new Map<string, HiddenDocAsset[]>()
  for (const asset of hidden) {
    if (asset.owner.kind !== 'job') continue
    const ofCall = ofCalls.get(asset.owner.callId)
    if (ofCall) ofCall.push(asset)
    else ofCalls.set(asset.owner.callId, [asset])
  }
  // The index in `hidden` of the first asset that no section so far read.
  // `hidden` and the sections are in doc order, so one sweep over `hidden`
  // gives each section its own hidden assets.
  let nextHidden = 0
  sections.forEach(({ section, from, text, chipSection }, sectionIndex) => {
    const chips = chipSection.blocks
    // A section with no chip has no call and no spacing.
    if (chips.length === 0) return
    const parts = sectionCallParts(chipSection)
    chips.forEach((block, index) => {
      const callState = toolCallState(block, section.id === streamingSectionId)
      const blockResults = results[sectionIndex][index]
      const intermediate = intermediateCall(block, callState, parts[index], ofCalls.get(block.id) ?? NO_HIDDEN_ASSETS, blockResults[0] ?? null, names)
      const shownResults = intermediate === null ? blockResults : blockResults.filter((result) => result.status !== 'finished')
      const { ownJobId: ownId } = parts[index]
      const ownResult = ownId === null ? undefined : blockResults.find((result) => result.id === ownId)
      calls.push({
        ...block,
        from: from + block.from,
        to: from + block.to,
        source: parts[index].source,
        state: callState,
        intermediate,
        ownJob: ownId === null ? null : { id: ownId, status: ownResult?.status ?? null, durationMs: ownResult?.durationMs ?? null },
        jobResults: shownResults.length > 0 ? shownResults : NO_JOB_RESULTS,
        summary: parts[index].summary,
      })
    })
    // Spaces stand for the text of the compaction block, which is out of
    // view under its chips, and for the text of each hidden asset, so that
    // their lines count as blank lines (`ChipSpacing`). A chip with only a
    // hidden asset between it and text, and no blank line, gets no space
    // there; the writers of an asset always put a blank line on one side.
    // The text is built from its parts in one pass: a copy of the whole
    // text for each hidden asset is slow in a long reply.
    const textParts: string[] = []
    // The end of the part of `text` that `textParts` holds.
    let at = Math.max(0, blockEnd - from)
    if (at > 0) textParts.push(' '.repeat(at))
    for (; nextHidden < hidden.length && hidden[nextHidden].to <= from + text.length; nextHidden++) {
      const end = hidden[nextHidden].to - from
      // The asset is before the section (in a user section, or in an
      // agent section with no chip), or in the compaction block, under
      // the spaces of the block.
      if (end <= at) continue
      const start = Math.max(at, hidden[nextHidden].from - from)
      textParts.push(text.slice(at, start), ' '.repeat(end - start))
      at = end
    }
    addSectionSpacing(spacing, at === 0 ? text : `${textParts.join('')}${text.slice(at)}`, from, chips)
  })
  return { calls, spacing }
}

/** Opens or closes the panel of every chip whose call has this id. */
const toggleToolCallOpenEffect = StateEffect.define<string>()

/** The ids of the calls whose panel is open. Keyed by call id, so a panel
 *  stays open when its running block becomes the final block. View state,
 *  never saved: ThreadEditor starts each tab with all panels closed and
 *  copies the set when it builds the state of the same tab again. */
const toolCallsOpenField = StateField.define<ReadonlySet<string>>({
  create: () => new Set<string>(),
  update(value, tr) {
    let next = value
    for (const effect of tr.effects) {
      if (!effect.is(toggleToolCallOpenEffect)) continue
      const copy = new Set(next)
      if (!copy.delete(effect.value)) copy.add(effect.value)
      next = copy
    }
    return next
  },
})

/** The ids of the calls whose panel is open in `state`. */
export function openToolCalls(state: EditorState): ReadonlySet<string> {
  return state.field(toolCallsOpenField, false) ?? new Set()
}

/** The effects that open the panel of each chip of the call `id` in
 *  `state`: none when it is open already, as the effect toggles. */
export function openToolCallEffects(state: EditorState, id: string): StateEffect<string>[] {
  return openToolCalls(state).has(id) ? [] : [toggleToolCallOpenEffect.of(id)]
}

/** The call that each drawn chip root shows. The open state changes the
 *  drawn DOM in place (`toolCallOpenUpdater`), which needs the call. */
const drawnCalls = new WeakMap<HTMLElement, RenderedToolCall>()

export const ROOT_CLASS = 'dez-tool-call'
export const CHIP_CLASS = 'dez-tool-call__chip'
export const NAME_CLASS = 'dez-tool-call__name'
const SUMMARY_CLASS = 'dez-tool-call__summary'
export const PANEL_CLASS = 'dez-tool-call__panel'
export const HEADING_CLASS = 'dez-tool-call__heading'
const RESULT_CLASS = 'dez-tool-call__result'
const JOB_RESULTS_CLASS = 'dez-tool-call__job-results'
const JOB_ASSET_CLASS = 'dez-tool-call__job-asset'
const RESULT_TEXT_CLASS = 'dez-tool-call__result-text'
const INTERMEDIATE_CLASS = 'dez-tool-call__intermediate'
const HIDDEN_PART_CLASS = 'dez-tool-call__hidden'
const ASSETS_CLASS = 'dez-tool-call__assets'
const TIME_CLASS = 'dez-tool-call__time'
const SPINNER_CLASS = 'dez-tool-call__spinner'

/** An open-end wrench. */
function wrenchIcon(): SVGSVGElement {
  return svgIcon('0 0 16 16', [
    ['path', { d: 'M13.42 4.37A3 3 0 1 1 11.63 2.58L11.45 4.55Z', ...ROUND_STROKE, 'stroke-width': '1.4' }],
    ['path', { d: 'M8.48 7.52L3.2 12.8', ...ROUND_STROKE, 'stroke-width': '1.8' }],
  ])
}

// The symbol of each type of what an intermediate call made. The image,
// video, and audio symbols are the ones of the id badges (assetIcons.ts),
// so that a type has one symbol in the whole editor.
const TYPE_ICONS: Readonly<Record<ModelOutput, () => SVGSVGElement>> = {
  image: () => assetIcon('image'),
  video: () => assetIcon('video'),
  audio: () => assetIcon('audio'),
  // Lines of text, the last one short.
  text: () => svgIcon('0 0 16 16', [['path', { d: 'M2.5 4.2h11M2.5 8h11M2.5 11.8h6.5', ...ROUND_STROKE, 'stroke-width': '1.3' }]]),
}

export function span(className: string, text?: string): HTMLSpanElement {
  const element = document.createElement('span')
  element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

const STATE_CLASS = 'dez-tool-call__state'
const STATE_WORDS: Partial<Record<ToolCallState, string>> = { error: 'failed', interrupted: 'interrupted', notRun: 'not run' }

/** The status of the own job of a call (`RenderedToolCall.ownJob`) as its
 *  chip shows it: `running` while the times of the job tell so
 *  (`dez.model/jobTimes/get`), else the status of its result. */
export type ChipJobStatus = 'running' | JobResultStatus

/** What the chip of a call shows of its own job: its status, and its time
 *  from one second on. Each is null while nothing tells it: the job was
 *  cancelled, or it ran in an earlier start of Dez and no `jobs_wait`
 *  block gave its result. */
export interface ChipJob {
  status: ChipJobStatus | null
  time: ShownTime | null
}

// The state words of a job that did not finish. A call whose job runs has
// no word: its lead is the spinner.
const JOB_STATE_WORDS: Partial<Record<ChipJobStatus, string>> = { failed: 'failed', 'timed out': 'timed out' }

/** The chip's accessible name. Its `aria-label` replaces the text of the
 *  chip's parts, so it holds the summary and the state word too. For a
 *  `running` block, the word tells what the chip's lead shows, which screen
 *  readers skip: "running" for the spinner, or `phase`, where the call is
 *  in its group (`callPhase`): "waiting" for the still spinner. `note` is
 *  the label of an intermediate call (`intermediateLabel`), and
 *  `durationMs` the time that the call took. `job` is what the chip shows
 *  of the call's own job (`chipJob`): its status, and the time of an ended
 *  job. As on the chip, the job's time takes the place of the call's time,
 *  also while the job runs. A live time is left out: it would change the
 *  name each second. Empty parts are left out. A tool that Dez does not
 *  have is named as its chip names it. */
export function toolCallLabel(name: string, summary: string, state: ToolCallState, note = '', durationMs?: number, phase: CallPhase | null = null, job: ChipJob | null = null): string {
  const word = state === 'running' ? (phase ?? 'running') : STATE_WORDS[state]
  const tool = isUnrecognizedTool(name) ? `Tool call, ${UNRECOGNIZED_TOOL_TEXT} ${name}` : `Tool call ${name}`
  let took = durationMs === undefined ? '' : `took ${longDuration(durationMs)}`
  let jobWords = ''
  if (job?.status === 'running') {
    jobWords = 'job running'
    took = ''
  } else if (job?.status) {
    jobWords = job.status === 'finished' ? '' : `job ${job.status}`
    if (job.time) {
      jobWords = job.status === 'finished' ? `job took ${longDuration(job.time.ms)}` : `${jobWords} after ${longDuration(job.time.ms)}`
      took = ''
    }
  }
  return [tool, summary, word, took, jobWords, note].filter(Boolean).join(', ')
}

/** The time that a call took, as its block keeps it (`duration-ms`): only
 *  for a call that ran a second or more. An interrupted call has none, as
 *  in a request (`toolResult`, messages.ts). */
function finalCallTime(call: RenderedToolCall): ShownTime | null {
  return call.durationMs === undefined || call.state === 'interrupted' || call.state === 'running' ? null : { ms: call.durationMs, live: false }
}

/** Draws the time part of `chip`, or takes it away for `time` null. It
 *  goes after the state word, and before the intermediate part, which
 *  `renderIntermediate` keeps at the end. `ofJob`: the time is that of the
 *  call's own job, which its tooltip tells. */
function renderCallTime(chip: HTMLElement, time: ShownTime | null, ofJob = false): void {
  let part = chip.querySelector<HTMLElement>(`:scope > .${TIME_CLASS}`)
  if (!time) {
    part?.remove()
    return
  }
  if (!part) {
    part = span(TIME_CLASS)
    chip.insertBefore(part, chip.querySelector(`:scope > .${INTERMEDIATE_CLASS}`))
  }
  const words = timeWords(time)
  const description = ofJob ? `The job of this call ${time.live ? 'has run' : 'ran'} for ${words}` : `${time.live ? 'Running' : 'Ran'} for ${words}`
  drawTime(part, TIME_CLASS, time, description)
}

/** Draws the state word of `chip` after its summary, or takes it away for
 *  no word. */
function renderStateWord(chip: HTMLElement, word: string | undefined): void {
  let part = chip.querySelector<HTMLElement>(`:scope > .${STATE_CLASS}`)
  if (!word) {
    part?.remove()
    return
  }
  if (!part) {
    part = span(STATE_CLASS)
    chip.insertBefore(part, chip.querySelector(`:scope > .${TIME_CLASS}, :scope > .${INTERMEDIATE_CLASS}`))
  }
  if (part.textContent !== word) part.textContent = word
}

/** Shows on the chip of a `running` block whether its call waits for its
 *  turn in its group (`callPhase`), so that only the call that runs looks
 *  busy: a waiting call gets a still spinner with no shimmer (`dezTheme`).
 *  Returns whether `data-phase` changed. */
function renderCallPhase(chip: HTMLElement, phase: CallPhase | null): boolean {
  if ((chip.dataset.phase ?? null) === phase) return false
  if (phase === null) chip.removeAttribute('data-phase')
  else chip.dataset.phase = phase
  return true
}

// The summary of the chip of the running call `call`: while it is a
// `jobs_wait` call that sleeps, the jobs that it waits on, by name
// (`awaitedJobsText`); else its arguments.
function runningSummary(state: EditorState, call: RenderedToolCall, times: LiveTimes | null, sectionId: string | null): string {
  const awaited = awaitedJobs(times, sectionId, call.id)
  if (awaited.length === 0) return call.summary
  const names = modelDisplayNames(state)
  return awaitedJobsText(awaited, (ref) => modelLabel(ref, names).modelName)
}

// The phase, the summary, and the time of the chip of the running call
// `call` at `now`, for its first draw and for each tick, so that the two
// agree. Returns whether the phase or the summary changed: the chip's
// accessible name tells both (`renderIntermediate`).
function renderRunningCall(chip: HTMLElement, call: RenderedToolCall, state: EditorState, times: LiveTimes | null, sectionId: string | null, now: number): boolean {
  const phaseChanged = renderCallPhase(chip, callPhase(times, sectionId, call.id))
  const summaryChanged = renderSummary(chip, runningSummary(state, call, times, sectionId))
  renderCallTime(chip, callTime(times, sectionId, call.id, now))
  return phaseChanged || summaryChanged
}

// `renderRunningCall` with the live times of the view now.
function renderRunningCallNow(view: EditorView, chip: HTMLElement, call: RenderedToolCall): void {
  const streamingSectionId = view.state.field(streamingSectionField, false) ?? null
  renderRunningCall(chip, call, view.state, readLiveTimes(view.state), streamingSectionId, Date.now())
}

/** What the chip of a call shows of its own job `own` at `now`
 *  (`ChipJob`): the result that the doc holds, else the times of the job
 *  in `runs`. The time of the row rounds as the words of the result do
 *  (`endedJobMs`), so the chip does not change when the result comes into
 *  the doc. */
export function chipJob(own: OwnJob, runs: JobRuns, now: number): ChipJob {
  const run = runs.get(own.id)
  if (own.status !== null) {
    const ms = own.durationMs ?? (run && run.endedAt !== null ? endedJobMs(run.startedAt, run.endedAt) : null)
    return { status: own.status, time: ms === null ? null : shownTime(ms, false) }
  }
  return run ? { status: run.status, time: jobRunTime(run, now) } : { status: null, time: null }
}

// `chipJob` for the chip of `call` in `view` now; null for a call with no
// own job.
function chipJobNow(view: EditorView, call: RenderedToolCall): ChipJob | null {
  return call.ownJob && chipJob(call.ownJob, readJobRuns(view.state), Date.now())
}

/** Swaps the lead of `chip` in place: the spinner while its job runs, else
 *  the disclosure triangle. */
function renderLead(chip: HTMLElement, spinning: boolean): void {
  const lead = chip.firstElementChild
  if (!lead || lead.classList.contains(SPINNER_CLASS) === spinning) return
  const next = spinning ? span(SPINNER_CLASS) : disclosureTriangle()
  next.setAttribute('aria-hidden', 'true')
  lead.replaceWith(next)
}

// The parts of the chip of `call`, which does not run, that its own job
// gives (`job`, from `chipJob`): the spinner while the job runs, the state
// word of a job that did not finish, the time of the job in place of the
// time of the call (which is a second at most), and `data-job`, which the
// error look reads (`dezTheme`) and the ticker finds the chip by. For the
// first draw of the chip and for each tick, so that the two agree. The
// first second of a job that runs shows no time. A job that nothing tells
// of (`ChipJob`) leaves the call's own time. Returns whether the status
// changed: the chip's accessible name tells it (`renderIntermediate`).
function renderJobParts(chip: HTMLElement, call: RenderedToolCall, job: ChipJob): boolean {
  const status = job.status ?? ''
  const changed = chip.dataset.job !== status
  if (changed) chip.dataset.job = status
  renderLead(chip, job.status === 'running')
  renderStateWord(chip, job.status === null ? undefined : JOB_STATE_WORDS[job.status])
  if (job.time || job.status === 'running') renderCallTime(chip, job.time, true)
  else renderCallTime(chip, finalCallTime(call))
  return changed
}

// The live parts of each drawn chip of a call that runs, and of a call
// with a job of its own (`renderJobParts`), at each tick of `liveTimes.ts`,
// and the chip's name when a part that the name tells changed
// (`toolCallLabel`). A call that ends gets a new chip (`sameCall`), so the
// chips of the other states keep their DOM.
function renderLiveCallTimes(view: EditorView, times: LiveTimes | null, now: number): void {
  const streamingSectionId = view.state.field(streamingSectionField, false) ?? null
  for (const root of view.contentDOM.querySelectorAll<HTMLElement>(`.${ROOT_CLASS}[data-state="running"]`)) {
    const call = drawnCalls.get(root)
    const chip = root.querySelector<HTMLElement>(`:scope > .${CHIP_CLASS}`)
    if (!call || !chip) continue
    if (renderRunningCall(chip, call, view.state, times, streamingSectionId, now)) renderIntermediate(chip, call, chip.getAttribute('aria-expanded') === 'true', null)
  }
  const runs = readJobRuns(view.state)
  for (const chip of view.contentDOM.querySelectorAll<HTMLElement>(`.${ROOT_CLASS} > .${CHIP_CLASS}[data-job]`)) {
    const call = chip.parentElement && drawnCalls.get(chip.parentElement)
    if (!call?.ownJob) continue
    const job = chipJob(call.ownJob, runs, now)
    if (renderJobParts(chip, call, job)) renderIntermediate(chip, call, chip.getAttribute('aria-expanded') === 'true', job)
  }
}

/** The label of an intermediate chip: what the chip hides, and, while its
 *  panel is closed (`open` false), that it is hidden. A call that hides
 *  nothing (it runs, it failed, its reply ended first, or its assets are
 *  gone) is only named as intermediate. */
export function intermediateLabel({ assets, text }: IntermediateCall, open: boolean): string {
  const what = assets.length > 1 ? ' assets' : assets.length === 1 ? ' asset' : text !== '' ? ' text' : ''
  return `intermediate${what}${what === '' || open ? '' : ' hidden'}`
}

/** The type symbols of an intermediate chip, in the order of
 *  `MODEL_OUTPUTS`: each type of its hidden assets, or `text` for a hidden
 *  text. Before the job has a result, the chip tells what the call's model
 *  makes (`outputs`, null for a model that Dez does not know): the one type
 *  that is not text, or text for a model that makes only text. A job that
 *  ended with nothing to hide has no symbol: it made nothing of a type. */
export function intermediateSymbols({ assets, text, status }: IntermediateCall, outputs: readonly ModelOutput[] | null): ModelOutput[] {
  if (assets.length > 0) {
    const kinds = new Set<ModelOutput>()
    // No job makes a font, so a call hides none.
    for (const asset of assets) if (asset.kind !== 'font') kinds.add(asset.kind === 'image' ? 'image' : asset.tag.kind)
    return MODEL_OUTPUT_IDS.filter((id) => kinds.has(id))
  }
  if (text !== '') return ['text']
  if (status !== null || outputs === null) return []
  const made = outputs.filter((output) => output !== 'text')
  if (made.length === 0) return outputs.length > 0 ? ['text'] : []
  return made.length === 1 ? [made[0]] : []
}

// The outputs of the model that a `model_invoke` call names; null for a
// model that the model cache does not have.
function namedModelOutputs(call: RenderedToolCall): readonly ModelOutput[] | null {
  const ref = typeof call.arguments.model === 'string' ? parseModelRefKey(call.arguments.model) : null
  const model = ref && sbp('dez.model/modelCache/model', ref.providerId, ref.modelId) as ModelInfo | null
  return model ? effectiveOutputs(model) : null
}

// The intermediate data `intermediate` with the status of a job that its
// times tell failed or timed out (`job`), while no `jobs_wait` block gave
// its result: such a job makes nothing, so its chip hides nothing and
// shows no type of what its model makes. A job that finished keeps the
// data of the doc: its assets come when a reply takes its result.
function withFailedJob(intermediate: IntermediateCall | null, job: ChipJob | null): IntermediateCall | null {
  if (!intermediate || intermediate.status !== null || (job?.status !== 'failed' && job?.status !== 'timed out')) return intermediate
  return { ...intermediate, status: job.status }
}

/** Draws the intermediate part of `chip`, at its end, for an open or a
 *  closed panel, and the chip's accessible name, which holds the part's
 *  label, the phase of the call (`renderCallPhase`), and what the chip
 *  shows of the call's own job (`job`, from `chipJob`): an eye, the type
 *  symbols, and the label. The eye is closed while the chip hides
 *  something. It is open, and lit (`data-revealed`, `dezTheme`), while the
 *  open panel shows that. A job that ended with nothing to hide gives no
 *  eye: a closed eye would tell of a thing that is not there. A call that
 *  is not intermediate has no such part. */
function renderIntermediate(chip: HTMLElement, call: RenderedToolCall, open: boolean, job: ChipJob | null): void {
  chip.querySelector(`.${INTERMEDIATE_CLASS}`)?.remove()
  const intermediate = withFailedJob(call.intermediate, job)
  const label = intermediate ? intermediateLabel(intermediate, open) : ''
  // Only `renderCallPhase` writes `data-phase`, so it holds a `CallPhase`.
  const phase = (chip.dataset.phase ?? null) as CallPhase | null
  // The drawn summary, not `call.summary`: a running wait shows the jobs
  // that it waits on in its place (`runningSummary`).
  const summary = chip.querySelector(`.${SUMMARY_CLASS}`)?.textContent ?? ''
  chip.setAttribute('aria-label', toolCallLabel(call.name, summary, call.state, label, finalCallTime(call)?.ms, phase, job))
  if (!intermediate) return
  const part = span(INTERMEDIATE_CLASS)
  const hides = intermediate.assets.length > 0 || intermediate.text !== ''
  const revealed = open && hides
  if (revealed) part.setAttribute('data-revealed', '')
  if (hides || intermediate.status === null) {
    const eye = span('dez-tool-call__eye')
    eye.appendChild(eyeIcon(revealed))
    part.appendChild(eye)
  }
  // The model cache is read at each draw, not kept in the widget: a chip
  // that is drawn before the model list came has no symbol until its next
  // draw.
  for (const symbol of intermediateSymbols(intermediate, namedModelOutputs(call))) {
    const type = span('dez-tool-call__type')
    type.setAttribute('data-type', symbol)
    type.appendChild(TYPE_ICONS[symbol]())
    part.appendChild(type)
  }
  part.appendChild(span('dez-tool-call__intermediate-label', label))
  chip.appendChild(part)
}

/** Draws the summary part of `chip`, after the tool's name; none for an
 *  empty summary. Returns whether the drawn text changed. */
function renderSummary(chip: HTMLElement, summary: string): boolean {
  const part = chip.querySelector(`.${SUMMARY_CLASS}`)
  if ((part?.textContent ?? '') === summary) return false
  part?.remove()
  if (summary !== '') chip.querySelector(`.${NAME_CLASS}`)?.after(span(SUMMARY_CLASS, summary))
  return true
}

/** The triangle at the start of a chip that has a panel. It turns while
 *  the panel is open (`dezTheme`). */
export function disclosureTriangle(): HTMLSpanElement {
  return span('dez-tool-call__disclosure', '▶')
}

/** The chip part of a chip root (`ROOT_CLASS`): `lead` (a disclosure
 *  triangle or a spinner; none for a chip with no panel), `icon`, then
 *  `parts`. With `toggle`, the chip is a button that opens and closes its
 *  panel: a press, or Enter or Space while it has the focus, calls it. */
export function createChip(lead: HTMLElement | null, icon: SVGSVGElement, parts: readonly HTMLElement[], toggle: (() => void) | null): HTMLSpanElement {
  const chip = span(CHIP_CLASS)
  if (lead) {
    lead.setAttribute('aria-hidden', 'true')
    chip.appendChild(lead)
  }
  const iconBox = span('dez-tool-call__icon')
  iconBox.appendChild(icon)
  chip.append(iconBox, ...parts)
  if (!toggle) return chip
  chip.setAttribute('role', 'button')
  chip.tabIndex = 0
  chip.addEventListener('mousedown', (event) => {
    if (event.button === 0) toggle()
  })
  chip.addEventListener('keydown', (event) => {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    toggle()
  })
  return chip
}

// The chip of `call`, with what it shows of its own job (`job`, from
// `chipJob`).
function createCallChip(view: EditorView, call: RenderedToolCall, job: ChipJob | null): HTMLElement {
  // The spinner element stays as long as the widget, so its animation runs
  // without restarts until the call ends; for a job that runs, until it
  // ends (`renderLead`).
  const lead = call.state === 'running' || job?.status === 'running' ? span(SPINNER_CLASS) : disclosureTriangle()
  // The words go in their own span, so the name keeps the name's look
  // (`dezTheme`) and the flex gap spaces the two.
  const words = isUnrecognizedTool(call.name) ? [span('dez-tool-call__unrecognized', UNRECOGNIZED_TOOL_TEXT)] : []
  const chip = createChip(lead, wrenchIcon(), [...words, span(NAME_CLASS, call.name)], () => view.dispatch({ effects: toggleToolCallOpenEffect.of(call.id) }))
  renderStateWord(chip, STATE_WORDS[call.state])
  if (call.state === 'running') {
    renderRunningCallNow(view, chip, call)
    return chip
  }
  renderSummary(chip, call.summary)
  if (job) renderJobParts(chip, call, job)
  else renderCallTime(chip, finalCallTime(call))
  return chip
}

/** A read-only text field, with the thinking panel's sizing
 *  (`renderPillThinking` in thinkingPill.ts): a hidden mirror of the text
 *  and the textarea share one grid cell, so the field is as tall as its
 *  text without script measuring, and its box scrolls past its max height.
 *  The CSS shares the thinking field's rules in `dezTheme`. A text field
 *  gives native selection, select all, and copy of the text. `label` is the
 *  field's accessible name, and `placeholder` shows for a blank text.
 *  `boxClass` gives the box its look: the bordered box of a result, or
 *  the plain text of a parameter value (`createParameters`). */
export function createField(text: string, label: string, placeholder: string, boxClass = RESULT_CLASS): HTMLElement {
  const box = span(boxClass)
  const mirror = span('dez-tool-call__result-mirror', text)
  mirror.setAttribute('aria-hidden', 'true')
  const field = document.createElement('textarea')
  field.className = RESULT_TEXT_CLASS
  field.readOnly = true
  field.rows = 1
  field.spellcheck = false
  field.value = text
  field.placeholder = placeholder
  field.setAttribute('aria-label', label)
  box.append(mirror, field)
  return box
}

/** The press rule of the chip widgets (a tool call, the compaction chips):
 *  a press keeps the caret and the focus where they are, as a press on a
 *  role pill does, so the caret never goes onto the line of a chip by the
 *  mouse. Only a press in a native form control or in a text that the
 *  user can select keeps its default: a text field of a panel
 *  (`createField`), the selects, sliders, and find field of the filter bar
 *  of the kept assets (keptFilterBar.ts), and the clock's tooltip of the
 *  player of a clip. */
export function cancelChipPress(event: MouseEvent): void {
  const inControl = event.target instanceof Element && event.target.closest('input, select, textarea') !== null
  if (!inControl && !isInSelectableTooltip(event.target)) event.preventDefault()
}

/** The key of a hidden asset among the assets of one chip: an image's path
 *  and id tell its file, and a clip's kind and id never change (a Save or
 *  a Delete changes only its `src`). A font has no Save: every field of its
 *  tag that its card shows is in its key, so a changed tag gets a new
 *  card. */
function assetKey(asset: { kind: 'image', path: string, id: string | null, linked: boolean } | { kind: 'clip', tag: Pick<MediaTagData, 'kind' | 'id'> } | { kind: 'font', tag: FontTagData }): string {
  if (asset.kind === 'image') return JSON.stringify(['image', asset.path, asset.id, asset.linked])
  if (asset.kind === 'font') return JSON.stringify(['font', asset.tag.id, asset.tag.type, asset.tag.src, asset.tag.name])
  return JSON.stringify([asset.tag.kind, asset.tag.id])
}

/** The key of a drawn asset: `assetKey`, `linkedSrc` for a clip (the
 *  `linkedSrc` of a player is the one of its mount), and the job of an
 *  earlier reply for an image (`updateImageModel` changes only the model
 *  label of a drawn image). A drawn element whose key stays can stay: in a
 *  panel (`PanelAssetRow.key`) and in the preview box of a mention
 *  (assetPreview.ts). */
export function drawnAssetKey(asset: PanelAsset): string {
  if (asset.kind === 'clip') return `${assetKey(asset)}:${asset.linkedSrc}`
  return asset.kind === 'image' ? `${assetKey(asset)}:${JSON.stringify(asset.earlierJob)}` : assetKey(asset)
}

/** The key (`DrawnRow.key`) of each row that a panel draws. */
const drawnRowKeys = new WeakMap<Element, string>()

/** One row of a list that `drawRows` draws. */
interface DrawnRow {
  /** Tells the row from the others of its list, and stays the same while
   *  its element can stay. */
  key: string
  /** Makes the element of the row. */
  create: () => HTMLElement
  /** Gives the drawn element of the row, which `create` made for a row of
   *  the same key, the new data of the row. */
  update?: (element: HTMLElement) => void
}

/** Draws `rows` in `list`. A drawn row whose key is still there keeps its
 *  element, and a kept element moves only when the order changed: a
 *  player that leaves the document stops, and a field loses its focus.
 *  `takeDown` runs on each element whose key is gone, before it goes. */
function drawRows(list: HTMLElement, rows: readonly DrawnRow[], takeDown?: (element: HTMLElement) => void): void {
  const drawn = new Map<string, HTMLElement>()
  for (const element of list.children) drawn.set(drawnRowKeys.get(element) ?? '', element as HTMLElement)
  const next = rows.map((row) => {
    const kept = drawn.get(row.key)
    if (kept) {
      drawn.delete(row.key)
      row.update?.(kept)
      return kept
    }
    const element = row.create()
    drawnRowKeys.set(element, row.key)
    return element
  })
  for (const gone of drawn.values()) {
    takeDown?.(gone)
    gone.remove()
  }
  next.forEach((element, index) => {
    if (list.children[index] !== element) list.insertBefore(element, list.children[index] ?? null)
  })
}

/** A chip whose panel shows hidden assets: the chip of the call `callId`,
 *  which started the jobs `jobIds` (`IntermediateCall.jobIds`), or the
 *  assets chip of the compaction. */
export type AssetsChip =
  | { kind: 'call', callId: string, jobIds: readonly string[] }
  | { kind: 'compaction' }

/** Whether `chip` hides `asset`: the chip of a call owns an asset of a job
 *  that it started only when the asset names its call too
 *  (`findHiddenAssets`). A call that started no job hides nothing. */
function ownedBy(asset: HiddenAsset, chip: AssetsChip): boolean {
  if (chip.kind === 'compaction') return asset.owner.kind === 'compaction'
  return asset.owner.kind === 'job' && asset.owner.callId === chip.callId && chip.jobIds.includes(asset.owner.jobId)
}

/** One asset of a panel, as a row that a panel draws (`renderAssets`,
 *  `AssetList.vue`). Its key is `drawnAssetKey`, with a count before it,
 *  unique among the rows of a panel; `create` makes the element of the
 *  asset (`createPanelAssetElement`). */
export interface PanelAssetRow extends DrawnRow {
  asset: PanelAsset
  /** Gives the drawn element of the row, which `create` made for a row of
   *  the same key, the asset of this row: a clip's new tag
   *  (`updatePlayer`), and the new model label (`updateImageModel`). A font
   *  card has nothing to change: its key holds all that it shows. */
  update: (element: HTMLElement) => void
}

/** The element of `asset` in a panel or a preview box: an image with its
 *  toolbar, a clip in its player, a font in its card. `place` finds the
 *  text of the asset in the doc now; `scroller` is the scroll box of a
 *  player, as `createPlayer` takes it. */
export function createPanelAssetElement(view: EditorView, asset: PanelAsset, place: AssetPlace, scroller: Element | null): HTMLElement {
  if (asset.kind === 'image') return createImage(view, asset, place)
  if (asset.kind === 'font') return createFontCard(view, asset.tag, place)
  return createPlayer(view, asset.tag, asset.linkedSrc, asset.model, scroller, place)
}

/** The rows of `assets`, the hidden assets of `chip`, that `shown` keeps
 *  (each by its index in `assets`). Each asset tells where its text is in
 *  the doc now (`AssetPlace`) by its chip and its key, as its element is at
 *  the place of the chip. That text can be in a later agent section than
 *  the chip. `scroller` is the scroll box of the players of the rows, as
 *  `createPlayer` takes it. */
function panelAssetRows(view: EditorView, chip: AssetsChip, assets: readonly PanelAsset[], scroller: Element | null, shown?: (index: number) => boolean): PanelAssetRow[] {
  // How many of the assets so far have each key: two references to one
  // file (a duplicated line) are two rows. The count runs over all the
  // assets, before `shown` drops some: else a later duplicate would get
  // the key and the doc place of an earlier one.
  const counts = new Map<string, number>()
  const rows = assets.map((asset): PanelAssetRow => {
    const key = assetKey(asset)
    const count = counts.get(key) ?? 0
    counts.set(key, count + 1)
    const place: AssetPlace = () => hiddenAssets(view.state)
      .filter((hidden) => ownedBy(hidden, chip) && assetKey(hidden.kind === 'image' ? { ...hidden.image, kind: 'image' } : hidden) === key)[count]?.from ?? null
    return {
      key: `${count}:${drawnAssetKey(asset)}`,
      asset,
      create: () => createPanelAssetElement(view, asset, place, scroller),
      update: (element) => {
        if (asset.kind === 'image') updateImageModel(element, asset.model)
        else if (asset.kind === 'clip') updatePlayer(element, asset.tag, asset.model)
      },
    }
  })
  return shown ? rows.filter((_, index) => shown(index)) : rows
}

/** Draws the assets of `assets`, the hidden assets of `chip`, that
 *  `shown` keeps (`panelAssetRows`) in `list`, and gives how many it drew:
 *  each as it shows at its own place when it is not hidden: an image with
 *  its toolbar, a clip in its player, a font in its card (`createImage`,
 *  `createPlayer`, `createFontCard`).
 *
 *  A drawn asset that is still there keeps its element, and a kept element
 *  moves only when the order changed: a player that leaves the document
 *  stops, and ends its fullscreen. So a Save of a hidden clip, which
 *  changes its tag, keeps its player, and a new model label changes in
 *  place (`PanelAssetRow.update`). A clip whose `linkedSrc` changed gets
 *  a new player, as the `linkedSrc` of a player is the one of its mount
 *  (`MediaWidget.updateDOM` does the same).
 *
 *  The list has no scroll box of its own: it scrolls with the text, so a
 *  player loads its clip when it comes near the view of the editor. */
function renderAssets(view: EditorView, list: HTMLElement, chip: AssetsChip, assets: readonly PanelAsset[], shown?: (index: number) => boolean): number {
  const rows = panelAssetRows(view, chip, assets, view.scrollDOM, shown)
  drawRows(list, rows, destroyPlayer)
  return rows.length
}

interface MountedAssetList {
  app: App
  rows: ShallowRef<PanelAssetRow[]>
  /** The mounted `AssetList.vue`; null while it is not mounted. */
  list: InstanceType<typeof AssetList> | null
}

/** The `AssetList.vue` app that each long list (`renderAssetList`) holds. */
const mountedAssetLists = new WeakMap<Element, MountedAssetList>()

/** `renderAssets` for a list that can be long (the kept assets of a
 *  compaction): the list has a scroll box of its own, and only the rows
 *  near view have an element (`AssetList.vue`). Every player loads its
 *  whole file and holds a connection to the sound server, which refuses
 *  new ones past some count; a player that it refused shows the card of a
 *  clip that cannot play.
 *
 *  The players get no scroll box: each loads its clip when its row gets
 *  its element. The list already draws only the rows near its visible
 *  part, some of them outside its box, so that their clips are there when
 *  they scroll in. The "near the view" rule of a player sees no row outside
 *  the box of the list, so it would only take that head start away. */
function renderAssetList(view: EditorView, list: HTMLElement, chip: AssetsChip, assets: readonly PanelAsset[], shown?: (index: number) => boolean): number {
  const rows = panelAssetRows(view, chip, assets, null, shown)
  const mounted = mountedAssetLists.get(list)
  if (mounted) {
    mounted.rows.value = rows
    return rows.length
  }
  const shownRows = shallowRef(rows)
  // A function ref, as the render function of an app has no template refs.
  const app = createApp({ render: () => h(AssetList, { view, rows: shownRows.value, ref: (instance) => { mountedList.list = instance as MountedAssetList['list'] } }) })
  const mountedList: MountedAssetList = { app, rows: shownRows, list: null }
  mountedAssetLists.set(list, mountedList)
  app.mount(list)
  return rows.length
}

/** Asks the first long list (`renderAssetList`) in `root` to scroll its
 *  own box so that it draws row `index` (`AssetList.vue`); false when
 *  `root` holds no mounted long list. */
export function showLongListRow(root: Element, index: number): boolean {
  for (const element of root.querySelectorAll(`.${ASSETS_CLASS}`)) {
    const list = mountedAssetLists.get(element)?.list
    if (list) {
      list.showRow(index)
      return true
    }
  }
  return false
}

/** Takes down the players of the hidden clips that `panel` draws, before
 *  it leaves the document: only `destroyPlayer` frees a mounted player. A
 *  long list takes down its rows with its app. */
export function destroyPanelPlayers(panel: Element): void {
  for (const list of panel.querySelectorAll(`.${ASSETS_CLASS}`)) {
    const mounted = mountedAssetLists.get(list)
    if (mounted) {
      mounted.app.unmount()
      mountedAssetLists.delete(list)
    } else {
      for (const asset of list.children) destroyPlayer(asset as HTMLElement)
    }
  }
}

/** Draws the hidden assets of `chip` as the first part of its open
 *  `panel`: `heading`, then the assets that `shown` keeps, each by its
 *  index in `assets` (`renderAssets`, or `renderAssetList` when `long`).
 *  With no asset to draw, `text` shows in their place, in a field that has
 *  the heading as its name. The part is gone when it has no asset and no
 *  text. */
export function renderHiddenPart(view: EditorView, panel: HTMLElement, chip: AssetsChip, heading: string, assets: readonly PanelAsset[], { text = '', long = false, shown }: { text?: string, long?: boolean, shown?: (index: number) => boolean } = {}): void {
  let part = panel.querySelector<HTMLElement>(`.${HIDDEN_PART_CLASS}`)
  if (assets.length === 0 && text === '') {
    if (part) destroyPanelPlayers(part)
    part?.remove()
    return
  }
  if (!part) {
    part = span(HIDDEN_PART_CLASS)
    part.append(span(HEADING_CLASS), span(ASSETS_CLASS))
    panel.prepend(part)
  }
  const [headingElement, list] = part.children
  const drawn = long ? renderAssetList(view, list as HTMLElement, chip, assets, shown) : renderAssets(view, list as HTMLElement, chip, assets, shown)
  part.querySelector(`.${RESULT_CLASS}`)?.remove()
  headingElement.textContent = heading
  if (drawn === 0) part.appendChild(createField(text, heading, ''))
}

/** Draws what the call hides in its open `panel` (`renderHiddenPart`): its
 *  hidden assets, else the text of its job, as the reason to open the chip
 *  of an intermediate call is to see that. */
function renderIntermediatePart(view: EditorView, panel: HTMLElement, call: RenderedToolCall): void {
  const assets = call.intermediate?.assets ?? []
  const heading = assets.length > 1 ? 'Intermediate assets' : assets.length === 1 ? 'Intermediate asset' : 'Intermediate text'
  renderHiddenPart(view, panel, { kind: 'call', callId: call.id, jobIds: call.intermediate?.jobIds ?? [] }, heading, assets, { text: call.intermediate?.text ?? '' })
}

/** The part of an open panel that shows the copies of the pictures that a
 *  model was shown (`ShownPicture`), so that the user sees what the model
 *  saw: `heading`, then each picture (`createShownPicture`) under the text
 *  that went before it in the requests. `chip` is the chip of the panel. */
export function createPictures(view: EditorView, pictures: readonly ShownPicture[], heading: string, chip: PictureChip): HTMLElement[] {
  const items = pictures.map((picture) => {
    const item = span('dez-tool-call__picture')
    item.append(span('dez-tool-call__picture-label', picture.label), createShownPicture(view, picture, chip))
    return item
  })
  return [span(HEADING_CLASS, heading), ...items]
}

/** The chip of `call` for its pictures (`PictureChip`), found by the id of
 *  the call, as its place and its block can change while it shows. */
function callPictureChip(view: EditorView, call: RenderedToolCall): PictureChip {
  const callIn = (state: EditorState) => renderedToolCalls(state).find((rendered) => rendered.id === call.id)
  return {
    place: () => callIn(view.state)?.from ?? null,
    pictures: (state) => callIn(state)?.pictures ?? [],
  }
}

// The rows of the arguments `parameters` of a call: each name, then its
// value, a text as it is and any other value as its JSON text. A value is
// a read-only field with the look of plain text, so the user can select
// and copy it (but not edit it); a name is not selectable. The name of the
// field of a value of the tool call `callNumber` of the code of a `js_eval`
// call tells that call, as its result field does, so that no two fields
// of a panel have the same name.
function createParameters(parameters: readonly [string, ToolArgumentValue][], callNumber?: number): HTMLElement {
  const rows = span('dez-tool-call__parameters')
  const owner = callNumber === undefined ? '' : ` of tool call ${callNumber}`
  for (const [name, value] of parameters) {
    const valueText = typeof value === 'string' ? value : JSON.stringify(value)
    rows.append(span('dez-tool-call__parameter-name', name), createField(valueText, `Parameter ${name}${owner}`, '', 'dez-tool-call__parameter-value'))
  }
  return rows
}

// What the panel says after the tool of a tool call of the code that did
// not end well.
const BRIDGED_STATE_WORDS: Partial<Record<BridgedCallStatus, string>> = { error: 'failed', cut: 'not finished' }

// What the result field of a tool call of the code shows when the code
// ended before the call did: such a call has no result.
const BRIDGED_CUT_TEXT = 'The code ended before this tool call did.'

/** The part of the open panel of a `js_eval` call that lists the tool
 *  calls of its code (`BridgedCalls`): a heading, then each call with its
 *  tool, how it ended (`BRIDGED_STATE_WORDS`), its arguments, and what the
 *  code got from it, in a field. A last line tells how many calls the list
 *  does not hold. */
function createBridgedCalls({ calls, more }: BridgedCalls): HTMLElement[] {
  const list = span('dez-tool-call__bridged')
  calls.forEach((call, index) => {
    const item = span('dez-tool-call__bridged-call')
    item.setAttribute('data-status', call.status)
    const title = span('dez-tool-call__bridged-title')
    title.appendChild(span('dez-tool-call__bridged-name', call.name))
    const word = BRIDGED_STATE_WORDS[call.status]
    if (word) title.appendChild(span('dez-tool-call__bridged-state', word))
    item.appendChild(title)
    const parameters = Object.entries(call.arguments)
    if (parameters.length > 0) item.appendChild(createParameters(parameters, index + 1))
    const result = createField(call.result, `Result of tool call ${index + 1}`, call.status === 'cut' ? BRIDGED_CUT_TEXT : EMPTY_TOOL_RESULT)
    if (call.status === 'error') result.setAttribute('data-error', '')
    item.appendChild(result)
    list.appendChild(item)
  })
  if (more > 0) list.appendChild(span('dez-tool-call__bridged-more', `${countOf(more, 'more tool call')} of the code ${more === 1 ? 'is' : 'are'} not in this list.`))
  return [span(HEADING_CLASS, 'Tool calls of the code'), list]
}

/** An `@id` of the Job result part of a panel: an asset that the reply
 *  took from a job (`jobResultParts`). */
export interface PanelMention {
  id: string
  kind: JobAssetKind
}

type PanelMentionRule = (state: EditorState, mention: PanelMention) => boolean

/** Whether the editor draws the asset that an `@id` of a Job result part
 *  names. The mention chips give the rule (`mentionChips()`): with it, such
 *  an id is a mention chip, which a press and a rest of the pointer take.
 *  With no rule, every id is plain text. */
export const panelMentionRule = Facet.define<PanelMentionRule, PanelMentionRule | null>({ combine: (rules) => rules[0] ?? null })

/** The asset that each drawn `@id` element of a Job result part names. */
const panelMentions = new WeakMap<Element, PanelMention>()

/** The `@id` of a Job result part of `view` whose element holds `target`,
 *  and that element, when the id is a mention chip
 *  (`markPanelMentions`); null for any other target. */
export function panelMentionAt(view: EditorView, target: EventTarget | null): { element: HTMLElement, mention: PanelMention } | null {
  const element = target instanceof Element ? target.closest<HTMLElement>(`.${JOB_ASSET_CLASS}.${MENTION_CLASS}`) : null
  const mention = element && view.contentDOM.contains(element) ? panelMentions.get(element) : undefined
  return element && mention ? { element, mention } : null
}

// Gives each `@id` of the Job result parts in `root` the class of a mention
// chip while it names an asset that the editor draws in `state`
// (`panelMentionRule`), and takes the class off when it does not: an id
// whose asset is gone is plain text, with no press and no box.
function markPanelMentions(state: EditorState, root: ParentNode): void {
  const rule = state.facet(panelMentionRule)
  for (const element of root.querySelectorAll(`.${JOB_ASSET_CLASS}`)) {
    const mention = panelMentions.get(element)
    element.classList.toggle(MENTION_CLASS, rule !== null && mention !== undefined && rule(state, mention))
  }
}

// The key of the drawn element of a job result (`DrawnRow.key`): each
// part of the result that `createJobResult` draws.
function jobResultKey({ id, status, text, durationMs }: JobResult): string {
  return JSON.stringify([id, status, text, durationMs ?? null])
}

/** The element of one job result in the Job result part of a panel: a
 *  title with the id of the job, its status, and how long it ran (when the
 *  result tells it); then its text in a field, and the ids of the assets
 *  that the reply took (`jobResultParts`). The field is left out when the
 *  job gave only assets. */
function createJobResult(result: JobResult): HTMLElement {
  const item = span('dez-tool-call__job')
  item.setAttribute('data-status', result.status)
  const title = span('dez-tool-call__job-title')
  title.append(span('dez-tool-call__job-id', result.id), span('dez-tool-call__job-state', result.status))
  if (result.durationMs !== undefined) {
    const time = span('dez-tool-call__job-time', shortDuration(result.durationMs))
    time.title = `Ran for ${longDuration(result.durationMs)}`
    title.appendChild(time)
  }
  item.appendChild(title)
  const { text, assets } = jobResultParts(result.text)
  if (text.trim() !== '' || assets.length === 0) {
    const field = createField(text, `Result of job ${result.id}`, NO_JOB_OUTPUT_TEXT)
    if (result.status !== 'finished') field.setAttribute('data-error', '')
    item.appendChild(field)
  }
  if (assets.length > 0) {
    const list = span('dez-tool-call__job-assets')
    for (const asset of assets) {
      const element = span(JOB_ASSET_CLASS, `@${asset.id}`)
      element.setAttribute('data-asset-id', asset.id)
      panelMentions.set(element, asset)
      list.appendChild(element)
    }
    item.appendChild(list)
  }
  return item
}

/** Draws `results`, the job results of a call
 *  (`RenderedToolCall.jobResults`), in `part`, the Job result part of its
 *  open panel: a heading, then each result (`createJobResult`), with the
 *  mention chips of `state` (`markPanelMentions`). A result that stays
 *  keeps its element (`drawRows`), so a result that comes during the reply
 *  leaves the selection and the focus of the fields of the others. With no
 *  result the part is empty, and its CSS hides it. */
function renderJobResults(state: EditorState, part: HTMLElement, results: readonly JobResult[]): void {
  if (results.length === 0) {
    part.replaceChildren()
    return
  }
  if (part.childElementCount === 0) part.append(span(HEADING_CLASS), span('dez-tool-call__jobs'))
  const [heading, list] = part.children
  heading.textContent = results.length > 1 ? 'Job results' : 'Job result'
  drawRows(list as HTMLElement, results.map((result) => ({ key: jobResultKey(result), create: () => createJobResult(result) })))
  markPanelMentions(state, part)
}

function createPanel(view: EditorView, call: RenderedToolCall): HTMLElement {
  const panel = span(PANEL_CLASS)
  // The code of a `js_eval` call shows as code, in a field: it has many
  // lines, and the user selects and copies it.
  const code = call.name === JS_EVAL_TOOL.name ? call.arguments[JS_EVAL_CODE_PARAMETER] : undefined
  const shownCode = typeof code === 'string' ? code : null
  if (shownCode !== null) panel.append(span(HEADING_CLASS, 'Code'), createField(shownCode, 'Code', ''))
  const parameters = Object.entries(call.arguments).filter(([name]) => shownCode === null || name !== JS_EVAL_CODE_PARAMETER)
  if (parameters.length > 0) panel.append(span(HEADING_CLASS, 'Parameters'), createParameters(parameters))
  const result = createField(call.state === 'interrupted' ? INTERRUPTED_TOOL_RESULT : call.result, 'Result', call.state === 'running' ? 'Running…' : EMPTY_TOOL_RESULT)
  if (call.state === 'error' || call.state === 'interrupted') result.setAttribute('data-error', '')
  // The Job result part is always there, as a result can come while the
  // panel is open (`ToolCallWidget.updateDOM`).
  const jobResults = span(JOB_RESULTS_CLASS)
  renderJobResults(view.state, jobResults, call.jobResults)
  panel.append(span(HEADING_CLASS, 'Result'), result, jobResults)
  if (call.pictures) panel.append(...createPictures(view, call.pictures, call.pictures.length > 1 ? 'Pictures' : 'Picture', callPictureChip(view, call)))
  if (call.bridged) panel.append(...createBridgedCalls(call.bridged))
  renderIntermediatePart(view, panel, call)
  return panel
}

/** Draws the open or closed state of the chip root `root`: the chip's
 *  state for screen readers, its title (`title`, which tells what a press
 *  does), and the panel, which `createPanel` makes. Returns whether the
 *  panel came or went. */
export function renderOpenState(root: HTMLElement, open: boolean, title: string, createPanel: () => HTMLElement): boolean {
  const chip = root.querySelector<HTMLElement>(`.${CHIP_CLASS}`)
  if (!chip || chip.getAttribute('aria-expanded') === String(open)) return false
  chip.setAttribute('aria-expanded', String(open))
  chip.title = title
  const panel = root.querySelector(`.${PANEL_CLASS}`)
  if (open === (panel !== null)) return false
  if (panel) {
    destroyPanelPlayers(panel)
    panel.remove()
    root.removeAttribute('data-open')
  } else {
    root.appendChild(createPanel())
    root.setAttribute('data-open', '')
  }
  return true
}

/** `renderOpenState` for the chip of `call`, with its intermediate part,
 *  which shows whether the panel shows what the chip hides. */
function renderCallOpenState(view: EditorView, root: HTMLElement, call: RenderedToolCall, open: boolean): boolean {
  const chip = root.querySelector<HTMLElement>(`.${CHIP_CLASS}`)
  if (chip && chip.getAttribute('aria-expanded') !== String(open)) renderIntermediate(chip, call, open, chipJobNow(view, call))
  return renderOpenState(root, open, open ? 'Hide tool call' : 'Show tool call', () => createPanel(view, call))
}

// Every part of a call that the chip draws, but its intermediate data, its
// own job, its job results, and its summary, and the live time of a call
// that runs or of its job (`liveTimes.ts`). The block gives each of those
// parts but the state, and all of them are read from its text
// (`RenderedToolCall.source`): the id, the name, the arguments, the
// result, the time, the pictures, and the tool calls of the code. So one
// text compare stands for them all.
function sameCall(a: RenderedToolCall, b: RenderedToolCall): boolean {
  return a.state === b.state && a.source === b.source
}

// Whether two chips show the same intermediate data, field by field. The
// data holds no doc offsets.
function sameIntermediate(a: IntermediateCall | null, b: IntermediateCall | null): boolean {
  if (!a || !b) return a === b
  return a.text === b.text && a.status === b.status && sameItems(a.jobIds, b.jobIds, (id, other) => id === other) && sameItems(a.assets, b.assets, samePanelAsset)
}

// Whether two chips show the same result of the call's own job.
function sameOwnJob(a: OwnJob | null, b: OwnJob | null): boolean {
  if (!a || !b) return a === b
  return a.id === b.id && a.status === b.status && a.durationMs === b.durationMs
}

// Whether two chips show the same job results: each part that
// `createJobResult` draws.
function sameJobResults(a: readonly JobResult[], b: readonly JobResult[]): boolean {
  return sameItems(a, b, (result, other) => result.id === other.id && result.status === other.status && result.text === other.text && result.durationMs === other.durationMs)
}

/** A chip and, while open, its panel. The open state is not part of the
 *  widget: `toolCallOpenUpdater` changes it in place, so a chip that has
 *  the focus keeps it when Enter opens its panel (CM puts a changed widget
 *  into a new line element, which takes the focus away). */
class ToolCallWidget extends WidgetType {
  constructor(readonly call: RenderedToolCall) {
    super()
  }
  // Every part that `toDOM` draws must be compared here, or CM keeps stale
  // DOM. Doc offsets are left out: a stream token before a chip moves it.
  // CM asks for each chip on each doc change, so the compare makes no
  // text of a call: it reads the fields, and stops at the first
  // difference.
  eq(other: WidgetType): boolean {
    return other instanceof ToolCallWidget && sameCall(this.call, other.call) && this.call.summary === other.call.summary && sameIntermediate(this.call.intermediate, other.call.intermediate) && sameOwnJob(this.call.ownJob, other.call.ownJob) && sameJobResults(this.call.jobResults, other.call.jobResults)
  }
  toDOM(view: EditorView): HTMLElement {
    const root = span(ROOT_CLASS)
    root.setAttribute('data-state', this.call.state)
    root.appendChild(createCallChip(view, this.call, chipJobNow(view, this.call)))
    renderCallOpenState(view, root, this.call, openToolCalls(view.state).has(this.call.id))
    drawnCalls.set(root, this.call)
    root.addEventListener('mousedown', cancelChipPress)
    return root
  }
  // Four parts of a call change while its chip is drawn. Its hidden
  // assets: the job's result comes, a Save or a Delete changes the tag of
  // a hidden clip, or the trash takes a hidden image out of the doc. Its
  // job results, and the result of its own job: a `jobs_wait` block of a
  // later round gives the result of a job that it started
  // (`findJobResults`). Its summary: a new call of the same tool in the
  // section (`toolCallSummaries`). A new chip would make new players (a
  // clip that plays would stop, with no Save animation, as
  // `MediaWidget.updateDOM` tells), and take the focus from the chip, so
  // the drawn chip takes the new data in place. Any other change of the
  // call makes a new chip.
  updateDOM(dom: HTMLElement, view: EditorView, from: ToolCallWidget): boolean {
    const chip = dom.querySelector<HTMLElement>(`.${CHIP_CLASS}`)
    if (!chip || !drawnCalls.has(dom) || !sameCall(from.call, this.call)) return false
    drawnCalls.set(dom, this.call)
    const job = chipJobNow(view, this.call)
    if (this.call.state === 'running') {
      renderRunningCallNow(view, chip, this.call)
    } else {
      renderSummary(chip, this.call.summary)
      if (job) renderJobParts(chip, this.call, job)
    }
    // This also draws the chip's accessible name, which holds the summary.
    renderIntermediate(chip, this.call, chip.getAttribute('aria-expanded') === 'true', job)
    const panel = dom.querySelector<HTMLElement>(`.${PANEL_CLASS}`)
    if (panel) {
      renderIntermediatePart(view, panel, this.call)
      const jobResults = panel.querySelector<HTMLElement>(`:scope > .${JOB_RESULTS_CLASS}`)
      if (jobResults) renderJobResults(view.state, jobResults, this.call.jobResults)
    }
    // The panel can have a new height.
    measureLineHeights(view)
    return true
  }
  destroy(dom: HTMLElement): void {
    destroyPanelPlayers(dom)
  }
  // The widget takes its own events (the chip's press and keys, the
  // selection, select all, and copy of a text field: the code, a parameter
  // value, the result; the controls of a hidden asset); CM leaves them all
  // alone.
  ignoreEvent(): boolean {
    return true
  }
}

const collapsedLine = Decoration.line({ class: 'dez-tool-call-gap' })
const spaceAboveChip = Decoration.line({ class: 'dez-tool-call-line--after-content' })
const spaceBelowChip = Decoration.line({ class: 'dez-tool-call-line--before-content' })

function buildToolCallDecorations(state: EditorState): ToolCallDecorations {
  const { calls, spacing } = findRenderedToolCalls(state, state.field(streamingSectionField, false) ?? null, hiddenAssets(state), compactionBlockEnd(state.doc), modelDisplayNames(state))
  // A blank line between two chips can also be a line that goes out of
  // view with a hidden asset.
  const noHeightLines = [...new Set([...spacing.gapLines, ...hiddenLineStarts(state)])].sort((a, b) => a - b)
  return {
    calls,
    chips: Decoration.set(calls.map((call) => Decoration.replace({ widget: new ToolCallWidget(call) }).range(call.from, call.to))),
    // A line decoration goes at the start of a doc line. A chip starts at
    // one, but for a chip right after a separator char that lost its line
    // break.
    space: Decoration.set([
      ...spacing.contentAbove.map((chip) => spaceAboveChip.range(state.doc.lineAt(chip).from)),
      ...spacing.contentBelow.map((chip) => spaceBelowChip.range(state.doc.lineAt(chip).from)),
    ], true),
    noHeightLines,
    collapsed: Decoration.set(noHeightLines.map((line) => collapsedLine.range(line))),
  }
}

/** The lines that take no height in `state`: each of `noHeightLines`, but
 *  a line with a caret on it. On a line of no height the caret would not
 *  show, and the keys can put it there (an arrow key, or Enter at the end
 *  of a chip). Such a line is not an atomic range: the caret would still
 *  get into it (Enter, a stream that appends a group at the caret), and
 *  CM's Backspace and Delete take a whole atomic range, here both line
 *  breaks, which would join the two chips into one line of source. A
 *  selection that is not empty draws no caret, so it shows no line: Select
 *  All moves nothing. The line of a hidden asset that shows this way holds
 *  a short text in place of the asset (`HiddenAssetWidget`). */
function collapsedLines(state: EditorState, { noHeightLines, collapsed }: ToolCallDecorations): DecorationSet {
  if (noHeightLines.length === 0) return collapsed
  const caretLines = state.selection.ranges.filter((range) => range.empty).map((range) => state.doc.lineAt(range.head).from)
  if (!caretLines.some((line) => noHeightLines.includes(line))) return collapsed
  return Decoration.set(noHeightLines.filter((line) => !caretLines.includes(line)).map((line) => collapsedLine.range(line)))
}

/** Each tool block of an agent section is replaced by its chip. The block
 *  spans lines, which only decorations from a state field can replace. The
 *  ranges are atomic, so the caret is never inside the hidden text. The
 *  lines around the chips get their spacing (`ChipSpacing`), and the lines
 *  of the hidden assets take no height. A new model label of a hidden
 *  asset (`assetModelsChanged`) goes into the panel of its chip. */
const toolCallDecorationsField = StateField.define<ToolCallDecorations>({
  create: buildToolCallDecorations,
  update(value, tr) {
    const changed = tr.docChanged || sectionRolesChanged(tr) || assetModelsChanged(tr) || tr.state.field(streamingSectionField, false) !== tr.startState.field(streamingSectionField, false)
    return changed ? buildToolCallDecorations(tr.state) : value
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.chips),
    EditorView.decorations.from(field, (value) => value.space),
    EditorView.decorations.compute([field, 'selection'], (state) => collapsedLines(state, state.field(field))),
    EditorView.atomicRanges.of((view) => view.state.field(field).chips),
  ],
})

const NO_CALLS: readonly RenderedToolCall[] = []

/** The calls that the editor shows as chips in `state`, in doc order; none
 *  for a state without `markdownToolCalls()`. The array is the same object
 *  until the doc, the sections, the streaming section, or the names of the
 *  models change, so callers can cache by it. */
export function renderedToolCalls(state: EditorState): readonly RenderedToolCall[] {
  return state.field(toolCallDecorationsField, false)?.calls ?? NO_CALLS
}

/** Opens and closes the drawn panels in place when the open set changes;
 *  `toDOM` reads the set, so a chip that CM draws again is up to date. A
 *  change of the doc or of the roles can give an `@id` of a Job result
 *  part its asset, or take it away (`markPanelMentions`): the calls are
 *  new then. */
const toolCallOpenUpdater = ViewPlugin.define(() => ({
  update({ startState, state, view }: ViewUpdate) {
    if (renderedToolCalls(state) !== renderedToolCalls(startState)) markPanelMentions(state, view.contentDOM)
    const open = openToolCalls(state)
    if (open === openToolCalls(startState)) return
    let changed = false
    for (const root of view.contentDOM.querySelectorAll<HTMLElement>(`.${ROOT_CLASS}`)) {
      const call = drawnCalls.get(root)
      if (call && renderCallOpenState(view, root, call, open.has(call.id))) changed = true
    }
    if (changed) measureLineHeights(view)
  },
}))

/** Tool call chips for the thread editor (`buildState()` in
 *  `ThreadEditor.vue`), with the panels of `openCalls` open, and the hidden
 *  assets of the chips (`hiddenAssetsOfChips`). The chips are line blocks
 *  (`lineBlocks.ts`): that module has the rules that keep text off their
 *  lines, and the Backspace and Delete rules, which the editor's
 *  `sectionKeymap` binds. Find skips the hidden text (`protectedRanges` in
 *  `find.ts`). The CSS is in `dezTheme`. The state needs `sectionsField`
 *  and `streamingSectionField`. */
export function markdownToolCalls(openCalls?: ReadonlySet<string>): Extension {
  return [
    sectionSpansField,
    hiddenAssetsOfChips(),
    toolCallDecorationsField,
    openCalls ? toolCallsOpenField.init(() => openCalls) : toolCallsOpenField,
    toolCallOpenUpdater,
    liveTimes(renderLiveCallTimes),
    lineBlocks(renderedToolCalls),
  ]
}
