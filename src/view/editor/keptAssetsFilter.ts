import type { AssetKind } from '../../model/chat/assetMentions'
import type { MediaTagKind } from '../../model/chat/mediaTags'
import { parseModelRefKey } from '../../model/chat/modelRef'
import { countOf, countText } from '../../utils/countText'
import { clipSourceKind } from '../media/clipState'
import { UNKNOWN_PROVIDER, type ModelFacts } from '../modelLabel'
import type { PanelAsset } from './toolCalls'

// The rules of the filter bar of the assets chip of a compaction
// (compactionChip.ts): which kept assets the "Kept assets" list shows, and
// what the controls of the bar offer. All the filters apply at one time:
// the kind of the asset, the model that made it, a part of its id or of a
// font's name, and for the clips the shortest and the longest length. The
// filter is view state: Dez never saves it.
//
// A length is in whole seconds, as the player shows it (`clipLengthText`
// drops the part of a second): a clip whose player shows 0:03 fits a
// longest length of 0:03. Dez reads the length of a clip only from a file
// that it may read (`readableClipSrc`), with ffprobe
// (`dez.controller/media/clipLength`). A clip with no such file, or whose
// read gave no length, has an unknown length.

/** The filters of the kept assets. Null, or a blank `text`: that filter is
 *  not set. */
export interface KeptAssetsFilter {
  /** The kind of the assets that show. */
  readonly kind: AssetKind | null
  /** The `ModelFacts.key` of the model that made the assets that show, or
   *  `NO_MODEL`. */
  readonly model: string | null
  /** A part of the id, or of the font name, of the assets that show, as
   *  the user typed it. */
  readonly text: string
  /** The shortest and the longest length of the clips that show, in whole
   *  seconds. With a limit, only a clip of known length can show. */
  readonly minSeconds: number | null
  readonly maxSeconds: number | null
}

export const NO_FILTER: KeptAssetsFilter = { kind: null, model: null, text: '', minSeconds: null, maxSeconds: null }

/** The `model` of a filter for the assets that no model made: the files of
 *  the user, the outputs of the Dez tools, and the fonts. A `modelRefKey`
 *  always holds a `/`, so no model has this key. */
export const NO_MODEL = 'none'

/** The lengths of the clips that Dez read, in seconds, by the `src` of the
 *  clip (`readableClipSrc`). Null: Dez cannot tell the length of the file.
 *  A `src` that is not in the map waits for its read. */
export type ClipLengths = ReadonlyMap<string, number | null>

/** One option of a select of the filter bar. */
export interface FilterOption<Value extends string> {
  value: Value
  label: string
}

/** What the length slider of the clips of one kind shows. */
export interface LengthTrack {
  /** The longest known length of the clips, in whole seconds: the right
   *  end of the slider. Null while Dez knows no length. */
  maxSeconds: number | null
  /** How many clips have a file whose length Dez reads. */
  readable: number
  /** How many of those wait for their read. */
  pending: number
  /** How many clips have an unknown length: no file that Dez may read, or
   *  a read that gave no length. */
  unknown: number
}

/** A thumb of the length slider: the shortest or the longest length. */
export type LengthThumb = 'min' | 'max'

const KIND_NAMES: Readonly<Record<AssetKind, string>> = { image: 'Images', audio: 'Audio', video: 'Video', font: 'Fonts' }

// The kinds in the order of the type select: the key order of `KIND_NAMES`,
// whose `Record` type makes it hold every kind.
const KIND_ORDER = Object.keys(KIND_NAMES) as AssetKind[]

/** Whether a filter of `filter` is set. */
export function isFiltering(filter: KeptAssetsFilter): boolean {
  return filter.kind !== null || filter.model !== null || findQuery(filter.text) !== '' || filter.minSeconds !== null || filter.maxSeconds !== null
}

function keptAssetKind(asset: PanelAsset): AssetKind {
  return asset.kind === 'clip' ? asset.tag.kind : asset.kind
}

/** Whether `asset` is of the kind `kind`; any kind when null. */
function fitsKind(asset: PanelAsset, kind: AssetKind | null): boolean {
  return kind === null || keptAssetKind(asset) === kind
}

/** Whether the model `model` (`KeptAssetsFilter.model`) made `asset`; any
 *  model when null. */
function fitsModel(asset: PanelAsset, model: string | null): boolean {
  return model === null || (assetModel(asset)?.key ?? NO_MODEL) === model
}

/** Whether the assets of `kind` have a length: the clips. */
export function kindHasLength(kind: AssetKind | null): kind is MediaTagKind {
  return kind === 'audio' || kind === 'video'
}

/** The `src` of the clip `asset` when it is a file that Dez may read: a
 *  saved clip, a temp copy, or a linked file that counts where its tag is
 *  (`clipSourceKind`). Else null: a URL, no source, or a linked path that
 *  does not count, as the text of a model must never make Dez read a file
 *  of the computer. */
export function readableClipSrc(asset: PanelAsset): string | null {
  if (asset.kind !== 'clip') return null
  const source = clipSourceKind(asset.tag.src, asset.linkedSrc)
  return source === 'saved' || source === 'temp' || source === 'linked' ? asset.tag.src : null
}

/** Whether the list of the kept assets shows `asset` under `filter`, with
 *  the clip lengths `lengths`. The list first puts its filter in the track
 *  of the length slider (`filterInTrack`). */
export function keptAssetShown(asset: PanelAsset, filter: KeptAssetsFilter, lengths: ClipLengths): boolean {
  if (!fitsKind(asset, filter.kind) || !fitsModel(asset, filter.model)) return false
  if (!fitsQuery(asset, findQuery(filter.text))) return false
  if (filter.minSeconds === null && filter.maxSeconds === null) return true
  const seconds = shownLength(asset, lengths)
  return seconds !== null && seconds >= (filter.minSeconds ?? 0) && seconds <= (filter.maxSeconds ?? Infinity)
}

/** The place of the kept asset at `row` of `assets` in the list that
 *  `filter` thins: how many assets before it the list shows. Null when
 *  the filter hides it, or `assets` has no such row. */
export function shownRowIndex(assets: readonly PanelAsset[], row: number, filter: KeptAssetsFilter, lengths: ClipLengths): number | null {
  const asset: PanelAsset | undefined = assets[row]
  if (!asset || !keptAssetShown(asset, filter, lengths)) return null
  let index = 0
  for (let before = 0; before < row; before++) {
    if (keptAssetShown(assets[before], filter, lengths)) index++
  }
  return index
}

/** The heading of the list of the kept assets: "Kept assets", and with a
 *  filter, how many of the `total` assets it shows: "Kept assets: 12 of
 *  140". */
export function keptListHeading(shownCount: number, total: number, filter: KeptAssetsFilter): string {
  return isFiltering(filter) ? `Kept assets: ${countText(shownCount)} of ${countText(total)}` : 'Kept assets'
}

/** The options of the type select after "All types": each kind that
 *  `assets` have, with its count, in one fixed order. The kind `selected`
 *  has an option also when its last asset went, so that the select still
 *  shows it. */
export function kindOptions(assets: readonly PanelAsset[], selected: AssetKind | null): FilterOption<AssetKind>[] {
  const counts = new Map<AssetKind, number>()
  for (const asset of assets) {
    const kind = keptAssetKind(asset)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return KIND_ORDER.filter((kind) => counts.has(kind) || kind === selected).map((kind) => ({ value: kind, label: optionLabel(KIND_NAMES[kind], counts.get(kind) ?? 0) }))
}

/** The options of the Made by select after "Any model": "No model", then
 *  each model that made an asset of the kind `kind` (any kind when null) in
 *  `assets`, by its name, each with its count of those assets. None when
 *  no asset of the kind has a model, as the select then has nothing to
 *  choose. The option `selected` is there also when the last asset of the
 *  kind that it made went, with a count of 0: a model that made assets of
 *  other kinds only keeps its name, and a model that made no asset of any
 *  kind any more shows its id. */
export function modelOptions(assets: readonly PanelAsset[], kind: AssetKind | null, selected: string | null): FilterOption<string>[] {
  const models = new Map<string, { facts: ModelFacts, count: number }>()
  let selectedFacts: ModelFacts | null = null
  let unmarked = 0
  for (const asset of assets) {
    const facts = assetModel(asset)
    if (facts && facts.key === selected) selectedFacts = facts
    if (!fitsKind(asset, kind)) continue
    if (!facts) {
      unmarked++
      continue
    }
    const made = models.get(facts.key)
    if (made) made.count++
    else models.set(facts.key, { facts, count: 1 })
  }
  if (models.size === 0 && selected === null) return []
  if (selectedFacts && !models.has(selectedFacts.key)) models.set(selectedFacts.key, { facts: selectedFacts, count: 0 })
  const allFacts = [...models.values()].map(({ facts }) => facts)
  const options = [...models.values()].map(({ facts, count }) => ({ value: facts.key, name: modelOptionName(facts, allFacts), count }))
  if (selected !== null && selected !== NO_MODEL && !models.has(selected)) {
    options.push({ value: selected, name: parseModelRefKey(selected)?.modelId ?? selected, count: 0 })
  }
  options.sort((a, b) => a.name.localeCompare(b.name))
  const noModel = unmarked > 0 || selected === NO_MODEL ? [{ value: NO_MODEL, label: optionLabel('No model', unmarked) }] : []
  return [...noModel, ...options.map(({ value, name, count }) => ({ value, label: optionLabel(name, count) }))]
}

/** The slider of the clips of `kind` in `assets`, with the clip lengths
 *  `lengths`. Each clip counts, also one whose file another clip has. */
export function lengthTrack(assets: readonly PanelAsset[], kind: MediaTagKind, lengths: ClipLengths): LengthTrack {
  const track: LengthTrack = { maxSeconds: null, readable: 0, pending: 0, unknown: 0 }
  for (const asset of assets) {
    if (keptAssetKind(asset) !== kind) continue
    const src = readableClipSrc(asset)
    if (src !== null) track.readable++
    const seconds = src === null ? null : lengths.get(src)
    if (seconds === undefined) track.pending++
    else if (seconds === null) track.unknown++
    else track.maxSeconds = Math.max(track.maxSeconds ?? 0, Math.floor(seconds))
  }
  return track
}

/** The `src` of each clip of `kind` in `assets` whose length Dez may read
 *  and did not read yet, each one time: two clips can have one file, and
 *  one read is enough for both. */
export function lengthsToRead(assets: readonly PanelAsset[], kind: MediaTagKind, lengths: ClipLengths): string[] {
  const srcs = new Set<string>()
  for (const asset of assets) {
    if (keptAssetKind(asset) !== kind) continue
    const src = readableClipSrc(asset)
    if (src !== null && !lengths.has(src)) srcs.add(src)
  }
  return [...srcs]
}

/** The text that shows in place of the length slider of `track`: how far
 *  the reads of the lengths are, that no kept clip of the kind is left, or
 *  that Dez knows no length. Null when the slider shows. */
export function lengthNote(track: LengthTrack): string | null {
  if (track.pending > 0) return `Reading the lengths of the clips: ${countText(track.readable - track.pending)} of ${countText(track.readable)}`
  // Each clip counts in `readable` or in `unknown`. The type select keeps
  // a kind whose last kept clip went (`kindOptions`).
  if (track.readable === 0 && track.unknown === 0) return 'There is no kept clip of this type.'
  return track.maxSeconds === null ? 'Dez does not know the length of any of these clips.' : null
}

/** The tooltip of the length slider of `track`: the clips of unknown
 *  length, which show only while the slider sets no limit. Null when Dez
 *  knows every length. */
export function unknownLengthsTip(track: LengthTrack): string | null {
  if (track.unknown === 0) return null
  return `Dez does not know the length of ${countOf(track.unknown, 'clip')}: the list shows ${track.unknown === 1 ? 'it' : 'them'} only while the slider sets no limit.`
}

/** `filter` with the kind `kind`. A new kind clears the length limits: the
 *  slider of another clip kind has another track, and the other kinds have
 *  no slider. It also clears a model that made no asset of the new kind in
 *  `assets` (also "No model" when a model made each one): the list would
 *  be empty, with a model that Made by no longer offers (`modelOptions`). */
export function filterWithKind(filter: KeptAssetsFilter, kind: AssetKind | null, assets: readonly PanelAsset[]): KeptAssetsFilter {
  if (kind === filter.kind) return filter
  const keepsModel = assets.some((asset) => fitsKind(asset, kind) && fitsModel(asset, filter.model))
  return { ...filter, kind, model: keepsModel ? filter.model : null, minSeconds: null, maxSeconds: null }
}

/** The places of the two thumbs of a length slider whose right end is
 *  `trackMax` seconds: the limits of `filter`, put in the track. A side
 *  with no limit has its thumb at its end. */
export function lengthRange(filter: KeptAssetsFilter, trackMax: number): [min: number, max: number] {
  const max = Math.min(filter.maxSeconds ?? trackMax, trackMax)
  return [Math.min(filter.minSeconds ?? 0, max), max]
}

/** `filter` with its length limits as the length slider of its clip kind
 *  in `assets` shows them (`lengthRange`), for the list of the kept
 *  assets: the track can get shorter while a limit is set (a trash of the
 *  longest clip), and the list must show what the slider shows. A thumb at
 *  its end sets no limit, and with no known length no slider shows, so
 *  no limit counts. While a read of a length waits, the end of the track
 *  can still grow, and the limits stay as the user set them. */
export function filterInTrack(filter: KeptAssetsFilter, assets: readonly PanelAsset[], lengths: ClipLengths): KeptAssetsFilter {
  if (!kindHasLength(filter.kind) || (filter.minSeconds === null && filter.maxSeconds === null)) return filter
  const track = lengthTrack(assets, filter.kind, lengths)
  if (track.pending > 0) return filter
  const trackMax = track.maxSeconds ?? 0
  const [min, max] = lengthRange(filter, trackMax)
  const minSeconds = min > 0 ? min : null
  const maxSeconds = max < trackMax ? max : null
  return minSeconds === filter.minSeconds && maxSeconds === filter.maxSeconds ? filter : { ...filter, minSeconds, maxSeconds }
}

/** `filter` after the user moved the thumb `thumb` of a length slider
 *  whose right end is `trackMax` seconds to `seconds`. A thumb stops at
 *  the other thumb, so that the two never cross, and a thumb at its end of
 *  the track sets no limit on its side. */
export function withLengthLimit(filter: KeptAssetsFilter, thumb: LengthThumb, seconds: number, trackMax: number): KeptAssetsFilter {
  const [min, max] = lengthRange(filter, trackMax)
  const value = Math.round(seconds)
  if (thumb === 'min') {
    const limit = Math.min(Math.max(value, 0), max)
    return { ...filter, minSeconds: limit > 0 ? limit : null }
  }
  const limit = Math.max(Math.min(value, trackMax), min)
  return { ...filter, maxSeconds: limit < trackMax ? limit : null }
}

function assetModel(asset: PanelAsset): ModelFacts | null {
  return asset.kind === 'font' ? null : asset.model
}

/** The find text `text` as the assets match it: with no space at its ends,
 *  no leading `@` (the form of a mention), and in lower case. */
function findQuery(text: string): string {
  return text.replace(/^\s*@/, '').trim().toLowerCase()
}

/** Whether `query` (`findQuery`) is blank, or a part of the id of `asset`
 *  or of the name of a font, in any case. */
function fitsQuery(asset: PanelAsset, query: string): boolean {
  if (!query) return true
  const id = asset.kind === 'image' ? asset.id : asset.tag.id
  if (id?.toLowerCase().includes(query)) return true
  return asset.kind === 'font' && !!asset.tag.name?.toLowerCase().includes(query)
}

/** The length of the clip `asset` in whole seconds, as its player shows
 *  it. Null when Dez does not know it (yet). */
function shownLength(asset: PanelAsset, lengths: ClipLengths): number | null {
  const src = readableClipSrc(asset)
  const seconds = src === null ? null : lengths.get(src) ?? null
  return seconds === null ? null : Math.floor(seconds)
}

/** The name of the model `facts` among the models `models` of one select:
 *  its shown name; with the name of its provider when another model has
 *  the same name; with its key when they have the same provider name too
 *  (two deleted providers have no name, and the key holds the provider
 *  id). */
function modelOptionName(facts: ModelFacts, models: readonly ModelFacts[]): string {
  const sameName = models.filter((other) => other.key !== facts.key && other.name === facts.name)
  if (sameName.length === 0) return facts.name
  const provider = facts.providerName ?? UNKNOWN_PROVIDER
  const sameProvider = sameName.some((other) => (other.providerName ?? UNKNOWN_PROVIDER) === provider)
  return `${facts.name} · ${sameProvider ? facts.key : provider}`
}

function optionLabel(name: string, count: number): string {
  return `${name} (${countText(count)})`
}
