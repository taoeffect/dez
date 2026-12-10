import { blockJobStarts, JOBS_WAIT_TOOL, jobsWaitResults, type JobResult } from '../tools/jobs'
import { blockLinkedRule, isCarriedUserAssets, readCompactionBlock } from './compaction'
import { findFontTags, type FontTag } from './fontTags'
import { findImageReferences, IMAGE_HIDDEN_KEY, IMAGE_KEPT_KEY, isKeptImage, type ImageReference, type LinkedPathRule } from './images'
import { findMediaTags, isKeptClip, MEDIA_HIDDEN_ATTRIBUTE, type MediaTag } from './mediaTags'
import type { ToolBlock } from './toolBlocks'
import type { Role } from './types'

// Hidden assets: the images and clips that a call made as a part of its
// work (`is_intermediate` of `model_invoke`, of the `join_clips` and
// `ffmpeg` subcommands of `video`, and of the `invoke` subcommand of
// `apps`; `isIntermediateCall`, tools/registry.ts). The text of such an
// asset is where every asset of a job is: at the end of the reply when a
// wait for the job writes it. A wait is a `jobs_wait` call (`TabJobs.wait`,
// controller/jobs.ts), whose write goes after the blocks of its group, or
// the wait at the end of a reply (`TabJobs.settle`). A wait writes the
// asset of a job that ended before at its start, and else when the job
// ends, also while the wait goes on for other jobs. A job that ends while
// no wait runs gets its write at the next wait. The text has a marker
// that names its job (`IMAGE_HIDDEN_KEY`, `MEDIA_HIDDEN_ATTRIBUTE`). The
// editor shows it under the chip of the call that started that job, and
// not at its own place, so the chip shows it as soon as a wait writes it.
// A tool call of the code of a `js_eval` call can start the job too
// (`blockJobStarts`): the chip of that `js_eval` call then shows the asset.
//
// The marker alone hides nothing. An asset is hidden only while a chip of
// a call that started its job can show it: a tool block of its agent
// section, or of an earlier agent section (`findHiddenAssets`). A job can
// outlive its reply: a reply that the user stops, or that a new message
// interrupts, leaves its jobs to the next reply of the tab. So the
// `jobs_wait` block that gives the result of a job, and the assets of the
// job, can be in a later agent section than the block that started it.
// The asset of a deleted block, and the text in a user section, show as
// any other asset. Only the view hides it: its id, its `@id` mentions, the
// requests, and Delete Unreferenced Files treat it as any other asset.
//
// A compaction hides assets too: every asset of its block, with or without
// the kept mark (`IMAGE_KEPT_KEY`, `MEDIA_KEPT_ATTRIBUTE`), and, in the
// oldest layout, the kept assets of the user that an older Dez carried in
// a user section after the block. The editor shows them in the panel of
// the assets chip of the compaction (`findKeptAssets`). Only a compaction
// hides a font: no job makes one.
//
// This module is the one place that tells which assets are hidden.

/** Who shows a hidden asset in place of the text of the asset: the chip of
 *  the call `callId` (`ToolBlock.id`) that started the job `jobId`, or the
 *  assets chip of the compaction. */
export type HiddenAssetOwner =
  | { kind: 'job', jobId: string, callId: string }
  | { kind: 'compaction' }

// The text of an image, a clip, or a font in a section: `from` and `to`
// are the offsets of its reference or tag in the section text.
type AssetText = { from: number, to: number } & (
  | { kind: 'image', image: ImageReference }
  | { kind: 'clip', tag: MediaTag }
  | { kind: 'font', tag: FontTag }
)

/** One hidden asset of a section. `from` and `to` are the offsets of its
 *  reference or tag in the section text. */
export type HiddenAsset = AssetText & { owner: HiddenAssetOwner }

/** A section of a conversation, as the rule of the jobs reads it
 *  (`findHiddenAssets`, `findJobResults`).
 *
 *  The functions of this module keep what they read from one section
 *  alone by the object of that section (`bySection`). A caller that gives
 *  the same object again while a section stays as it is (the editor does)
 *  pays only for the sections that changed. So never change a section
 *  object after a call, and never change an array that a function of this
 *  module gave: it can be a kept one. */
export interface ChipSection {
  role: Role
  /** The text of the section; the offsets of the assets are in it. */
  text: string
  /** The tool blocks of `text` that show as chips, in order
   *  (`findToolBlocks`; the editor leaves out the blocks that it shows as
   *  text, and the ones in the compaction block). The blocks of a user
   *  section count for nothing: a block there is plain text. */
  blocks: readonly ToolBlock[]
}

/** A section as `findKeptAssets` reads it. */
interface TextSection {
  role: Role
  text: string
}

// `read` with a memory by section object: it runs one time for an object,
// and its value is kept as long as the object lives. So `read` takes its
// value from the section alone, and never gives `undefined`.
function bySection<Section extends object, Value>(read: (section: Section) => Value): (section: Section) => Value {
  const values = new WeakMap<Section, Value>()
  return (section) => {
    let value = values.get(section)
    if (value === undefined) {
      value = read(section)
      values.set(section, value)
    }
    return value
  }
}

const NO_ASSETS: readonly HiddenAsset[] = []
const NO_STARTS: ReadonlyMap<string, readonly number[]> = new Map()
const NO_JOB_IDS: readonly string[] = []

// The ids of the jobs that each block of a section started
// (`blockJobStarts`), in start order. None for a user section.
const blockJobIdsOf = bySection(({ role, blocks }: ChipSection): readonly (readonly string[])[] =>
  blocks.map((block) => role === 'agent' ? blockJobStarts(block).map(({ id }) => id) : NO_JOB_IDS))

// The index in the `blocks` of a section of each block that started a job
// (`blockJobIdsOf`), by job id, in text order. None for a user section.
const jobStartsOf = bySection((section: ChipSection): ReadonlyMap<string, readonly number[]> => {
  if (section.role !== 'agent' || section.blocks.length === 0) return NO_STARTS
  const starts = new Map<string, number[]>()
  blockJobIdsOf(section).forEach((ids, index) => {
    for (const id of ids) {
      const found = starts.get(id)
      if (found) found.push(index)
      else starts.set(id, [index])
    }
  })
  return starts
})

// The call id of the block of `section` whose chip owns what the job
// `jobId` gave at `from` in the text of that same section: the nearest
// block before `from` that started the job, else the first one after it
// (rule 1 of `findHiddenAssets`). Null when no block of the section
// started the job: an earlier section can then own it (`earlierStarts`).
function ownStartId(section: ChipSection, jobId: string, from: number): string | null {
  const own = jobStartsOf(section).get(jobId)
  return own ? section.blocks[own.findLast((block) => section.blocks[block].from < from) ?? own[0]].id : null
}

// The call id of the last block of `section` that started the job `jobId`
// (rule 2 of `findHiddenAssets`). The section has such a block.
function lastStartId(section: ChipSection, jobId: string): string {
  const started = jobStartsOf(section).get(jobId) ?? []
  return section.blocks[started[started.length - 1]].id
}

// A function that gives the index of the nearest section before the
// section `index` of `sections` that has a block that started the job
// `jobId`; `undefined` for none. It reads each section one time, in
// order, so the calls must come with an `index` that never goes down.
// A conversation of many replies has few jobs that a later reply took
// over, and a search back from each of them reads all the sections again.
function earlierStarts(sections: readonly ChipSection[]): (index: number, jobId: string) => number | undefined {
  // The last of the first `read` sections that started each job.
  const last = new Map<string, number>()
  let read = 0
  return (index, jobId) => {
    for (; read < index; read++) {
      for (const id of jobStartsOf(sections[read]).keys()) last.set(id, read)
    }
    return last.get(jobId)
  }
}

// Blank text before and after the range, up to the line breaks.
function isAloneOnItsLine(text: string, from: number, to: number): boolean {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  const lineEnd = text.indexOf('\n', to)
  return text.slice(lineStart, from).trim() === '' && text.slice(to, lineEnd < 0 ? text.length : lineEnd).trim() === ''
}

// What the rule of the hidden assets reads from one section alone.
interface MarkedAssets {
  /** The assets of the section with the hidden mark of a job, at a place
   *  where a chip can hide one, in text order. `own` is the hidden asset
   *  with the chip of a block of the section itself as its owner; null
   *  when no block of the section started the job, so that only an
   *  earlier section can own the asset. */
  assets: readonly { asset: AssetText, jobId: string, own: HiddenAsset | null }[]
  /** The hidden assets of the section, when the section alone tells them
   *  (each asset has its owner in the section); else null. */
  hidden: readonly HiddenAsset[] | null
}

const NOTHING_MARKED: MarkedAssets = { assets: [], hidden: NO_ASSETS }

const markedAssetsOf = bySection((section: ChipSection): MarkedAssets => {
  const { role, text, blocks } = section
  // Most sections have none.
  if (role !== 'agent' || !text.includes(`${IMAGE_HIDDEN_KEY}=`)) return NOTHING_MARKED
  const inBlock = (from: number) => blocks.some((block) => from >= block.from && from < block.to)
  const marked: { asset: AssetText, jobId: string }[] = []
  for (const image of findImageReferences(text, 'agent')) {
    const jobId = image.metadata.find((item) => item.key === IMAGE_HIDDEN_KEY)?.value
    if (jobId === undefined || inBlock(image.from) || !isAloneOnItsLine(text, image.from, image.to)) continue
    marked.push({ jobId, asset: { kind: 'image', from: image.from, to: image.to, image } })
  }
  for (const tag of findMediaTags(text, 'agent')) {
    const jobId = tag.other.find((attribute) => attribute.name === MEDIA_HIDDEN_ATTRIBUTE)?.value
    if (jobId === undefined || inBlock(tag.from)) continue
    marked.push({ jobId, asset: { kind: 'clip', from: tag.from, to: tag.to, tag } })
  }
  if (marked.length === 0) return NOTHING_MARKED
  marked.sort((a, b) => a.asset.from - b.asset.from)
  const hidden: HiddenAsset[] = []
  const assets = marked.map(({ asset, jobId }) => {
    const callId = ownStartId(section, jobId, asset.from)
    const own: HiddenAsset | null = callId === null ? null : { ...asset, owner: { kind: 'job', jobId, callId } }
    if (own) hidden.push(own)
    return { asset, jobId, own }
  })
  return { assets, hidden: hidden.length === assets.length ? hidden : null }
})

/** The assets that the chip of a call hides: for each of `sections` (a
 *  whole conversation, in order), its hidden assets in order, with offsets
 *  in its text.
 *
 *  An asset with the hidden mark of the job J belongs to the chip of one
 *  block that started J (`HiddenAssetOwner`):
 *  1. a block of its own section: the nearest one before it, else the
 *     first one after it. A reply writes the asset after the block, so
 *     only an edit puts the block after it, and the block still hides the
 *     asset: an edit that moves a block does not show the assets of its
 *     job. Two blocks of one section that started J also come only from an
 *     edit. The owner then names the nearest one, so that one panel shows
 *     the asset, and its trash and its Save find one text (a copy of a
 *     block has its call id too, so both chips of a copy show it).
 *  2. else the last such block of the nearest earlier agent section that
 *     has one: the reply of that section stopped, and a later reply took
 *     over its jobs and wrote the asset. A job id is unique only among the
 *     jobs of one reply and of the replies that took them over, so a
 *     nearer start of the same id is the start of a newer job.
 *  With no such block, the asset shows at its own place. An asset in a
 *  user section always shows, and a block there starts no job.
 *
 *  An image reference counts only when it is alone on its line, as the
 *  writer puts it: the editor hides whole lines, and other text on the
 *  line must stay in view. A media tag is always a whole line. A reference
 *  in the result of a block is a part of that block. */
export function findHiddenAssets(sections: readonly ChipSection[]): readonly (readonly HiddenAsset[])[] {
  const earlierStart = earlierStarts(sections)
  return sections.map((section, index) => {
    const { assets, hidden } = markedAssetsOf(section)
    if (hidden) return hidden
    const owned: HiddenAsset[] = []
    for (const { asset, jobId, own } of assets) {
      if (own) {
        owned.push(own)
        continue
      }
      const earlier = earlierStart(index, jobId)
      if (earlier !== undefined) owned.push({ ...asset, owner: { kind: 'job', jobId, callId: lastStartId(sections[earlier], jobId) } })
    }
    return owned
  })
}

// The assets with the kept mark in the text of a user section that holds
// the carried assets of the user (the oldest layout), in order: an image
// alone on its line, as in `findHiddenAssets`, and each clip.
const keptUserAssetsOf = bySection(({ text }: TextSection): readonly HiddenAsset[] => {
  // The mark of an image is `kept=…`, and the one of a clip `kept="…"`.
  if (!text.includes(`${IMAGE_KEPT_KEY}=`)) return NO_ASSETS
  const owner: HiddenAssetOwner = { kind: 'compaction' }
  const assets: HiddenAsset[] = []
  for (const image of findImageReferences(text, 'user')) {
    if (!isKeptImage(image) || !isAloneOnItsLine(text, image.from, image.to)) continue
    assets.push({ kind: 'image', owner, from: image.from, to: image.to, image })
  }
  for (const tag of findMediaTags(text, 'user')) {
    if (isKeptClip(tag)) assets.push({ kind: 'clip', owner, from: tag.from, to: tag.to, tag })
  }
  return assets.sort((a, b) => a.from - b.from)
})

// Every asset of the text of a compaction section before `to`, the end of
// its block, in order: the block shows only as its chips, so no asset in
// it can show at its own place. Its linked paths count by `rule`
// (`blockLinkedRule`).
function blockAssetsOf(text: string, to: number, rule: LinkedPathRule): HiddenAsset[] {
  const owner: HiddenAssetOwner = { kind: 'compaction' }
  const assets: HiddenAsset[] = []
  const blockText = text.slice(0, to)
  for (const image of findImageReferences(blockText, rule)) assets.push({ kind: 'image', owner, from: image.from, to: image.to, image })
  for (const tag of findMediaTags(blockText, rule)) assets.push({ kind: 'clip', owner, from: tag.from, to: tag.to, tag })
  for (const tag of findFontTags(blockText, rule)) assets.push({ kind: 'font', owner, from: tag.from, to: tag.to, tag })
  return assets.sort((a, b) => a.from - b.from)
}

// The assets of the compaction block of a first section
// (`blockAssetsOf`); null for a section with no valid block.
const compactionBlockAssetsOf = bySection(({ role, text }: TextSection): readonly HiddenAsset[] | null => {
  const block = role === 'agent' ? readCompactionBlock(text) : null
  return block && blockAssetsOf(text, block.to, blockLinkedRule(block))
})

/** Whether a section with this role and text, at a place after the first
 *  section, ends the run of the sections that the assets chip of the
 *  compaction reads (`findKeptAssets`): the first agent section with text
 *  after the compaction section. The editor keeps its chips while no
 *  section of that run changes (compactionChip.ts), so it reads the end
 *  of the run from this rule. */
export function endsKeptAssets({ role, text }: { role: Role, text: string }): boolean {
  return role === 'agent' && /\S/.test(text)
}

/** The assets that the assets chip of the compaction shows: for each of
 *  `sections` (a whole conversation, in order; `text` is the whole text of
 *  a section), its kept assets in order, with offsets in its text.
 *
 *  Only a compacted conversation has them (the first section is an agent
 *  section that starts with a valid block, so there are chips to show
 *  them under). In the compaction section, every image and clip of the
 *  block is hidden, with or without the kept mark (`blockAssetsOf`). In
 *  the user sections right after it (the oldest layout), an asset with the
 *  kept mark is hidden only in a section of the carried assets of the user
 *  (`isCarriedUserAssets`). The first agent section with text ends that
 *  run (`endsKeptAssets`); a blank section ends it as little as it ends
 *  the compaction message of a request. At any other place a marked
 *  asset shows as any other asset: in a kept message of the user of that
 *  layout, the mark only tells a request to send no pixels. */
export function findKeptAssets(sections: readonly TextSection[]): readonly (readonly HiddenAsset[])[] {
  const kept: (readonly HiddenAsset[])[] = sections.map(() => NO_ASSETS)
  const ofBlock = sections.length > 0 ? compactionBlockAssetsOf(sections[0]) : null
  if (!ofBlock) return kept
  kept[0] = ofBlock
  for (let index = 1; index < sections.length; index++) {
    const section = sections[index]
    if (endsKeptAssets(section)) break
    if (section.role === 'user' && isCarriedUserAssets(section.text)) kept[index] = keptUserAssetsOf(section)
  }
  return kept
}

/** A result of a job that a block started (`findJobResults`). */
export interface BlockJobResult extends JobResult {
  /** The call id (`ToolBlock.id`) of the `jobs_wait` block that gave the
   *  result. */
  waitCallId: string
}

// What the rule of the job results reads from one section alone.
interface WaitResults {
  /** For each block of the section: the results that the `jobs_wait`
   *  blocks of the section itself gave for the jobs that the block
   *  started, in start order; the first one for each job. */
  own: readonly (readonly BlockJobResult[])[]
  /** The results that the `jobs_wait` blocks of the section gave for the
   *  jobs that no block of the section started, in order: the jobs that
   *  its reply took over, whose blocks are in an earlier section. */
  taken: readonly BlockJobResult[]
}

const NO_RESULTS: readonly BlockJobResult[] = []

// Puts `result` into the results of the block `block` of `found`, by job
// id, unless that block has a result of the job already: the first one
// counts.
function addFirstResult(found: Map<number, Map<string, BlockJobResult>>, block: number, result: BlockJobResult): void {
  let byJob = found.get(block)
  if (!byJob) found.set(block, byJob = new Map())
  if (!byJob.has(result.id)) byJob.set(result.id, result)
}

const waitResultsOf = bySection((section: ChipSection): WaitResults => {
  const { role, blocks } = section
  if (role !== 'agent') return { own: blocks.map(() => NO_RESULTS), taken: NO_RESULTS }
  const found = new Map<number, Map<string, BlockJobResult>>()
  const taken: BlockJobResult[] = []
  for (const wait of blocks) {
    if (wait.name !== JOBS_WAIT_TOOL.name || wait.status !== 'success') continue
    for (const result of jobsWaitResults(wait.result)) {
      const given: BlockJobResult = { ...result, waitCallId: wait.id }
      const callId = ownStartId(section, result.id, wait.from)
      if (callId === null) {
        taken.push(given)
        continue
      }
      for (const block of jobStartsOf(section).get(result.id) ?? []) {
        if (blocks[block].id === callId) addFirstResult(found, block, given)
      }
    }
  }
  const ids = blockJobIdsOf(section)
  return {
    own: blocks.map((_, index) => {
      const byJob = found.get(index)
      return byJob ? ids[index].flatMap((id) => byJob.get(id) ?? []) : NO_RESULTS
    }),
    taken,
  }
})

/** The results of the jobs that each block of `sections` (a whole
 *  conversation, in order) started: for each section, one list for each
 *  of its `blocks`, with the result of each job of the block that has
 *  one, in start order (`blockJobStarts`; a `js_eval` block can start
 *  many jobs). A result is what a `jobs_wait` block of an agent section
 *  gave to the model for a job (`BlockJobResult.waitCallId`). It belongs
 *  to the block that the rule of `findHiddenAssets` gives, with the
 *  `jobs_wait` block in the place of the asset: so it can be in a later
 *  agent section than the block that started the job. It also belongs to
 *  each copy of that block in its section (a block of the job with the
 *  same call id), as each chip of a copy shows the assets of the job.
 *  When two `jobs_wait` blocks give a result of one job to a block, the
 *  first one counts. A job has no result while it runs, when its replies
 *  ended first, when it was cancelled, or when the `jobs_wait` block is
 *  gone. */
export function findJobResults(sections: readonly ChipSection[]): readonly (readonly (readonly BlockJobResult[])[])[] {
  const results = sections.map((section) => waitResultsOf(section).own)
  const earlierStart = earlierStarts(sections)
  // The results that later sections give to the blocks of an earlier
  // section: by the index of that section, then as `addFirstResult` keeps
  // them.
  const later = new Map<number, Map<number, Map<string, BlockJobResult>>>()
  sections.forEach((section, index) => {
    for (const result of waitResultsOf(section).taken) {
      const earlier = earlierStart(index, result.id)
      if (earlier === undefined) continue
      const { blocks } = sections[earlier]
      const callId = lastStartId(sections[earlier], result.id)
      let found = later.get(earlier)
      if (!found) later.set(earlier, found = new Map())
      for (const block of jobStartsOf(sections[earlier]).get(result.id) ?? []) {
        if (blocks[block].id === callId) addFirstResult(found, block, result)
      }
    }
  })
  // A kept list (`WaitResults.own`) must stay as it is, so the results of
  // a later section go into copies. The results that a section itself
  // gives count first, as they come first.
  for (const [index, found] of later) {
    const merged = results[index].slice()
    const ids = blockJobIdsOf(sections[index])
    for (const [block, byJob] of found) {
      const own = merged[block]
      merged[block] = ids[block].flatMap((id) => own.find((result) => result.id === id) ?? byJob.get(id) ?? [])
    }
    results[index] = merged
  }
  return results
}
