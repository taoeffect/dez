import type { AssetKind } from '../../model/chat/assetMentions'
import { clipLengthText } from '../assetFacts'
import type { KeptFilterState } from './compactionChip'
import {
  NO_FILTER,
  filterWithKind,
  isFiltering,
  kindHasLength,
  kindOptions,
  lengthNote,
  lengthRange,
  lengthTrack,
  modelOptions,
  unknownLengthsTip,
  withLengthLimit,
  type FilterOption,
  type KeptAssetsFilter,
  type LengthThumb,
} from './keptAssetsFilter'
import { span, type PanelAsset } from './toolCalls'

// The filter bar of the assets panel of a compaction (compactionChip.ts):
// the first row of the panel, which filters the "Kept assets" list
// (keptAssetsFilter.ts). It is plain DOM in the widget of the chips, as the
// rest of the panel. The filter is in the editor state: the bar only shows
// it, and asks for a new one (`ChangeKeptFilter`). A new filter or new data
// draws the bar again in place: its elements stay, so a focused field keeps
// its focus and caret, and an open select stays open.
//
// A press in a control keeps its default (`cancelChipPress`, toolCalls.ts),
// and the widget takes its own events, so no key of the editor reaches a
// control. The CSS is in `dezTheme`.

/** Asks the editor for a new filter of the kept assets: `change` gets the
 *  filter of the editor state when the user acts. */
export type ChangeKeptFilter = (change: (filter: KeptAssetsFilter) => KeptAssetsFilter) => void

const BAR_CLASS = 'dez-kept-filter'
const VALUE_CLASS = `${BAR_CLASS}__value`

/** The elements of a drawn bar. */
interface FilterBar {
  root: HTMLElement
  kind: HTMLSelectElement
  /** The length slider of the clips, with its values, or a note in its
   *  place (`lengthNote`). */
  length: HTMLElement
  slider: HTMLElement
  thumbs: Record<LengthThumb, HTMLInputElement>
  values: Record<LengthThumb, HTMLElement>
  note: HTMLElement
  model: HTMLSelectElement
  find: HTMLInputElement
  clear: HTMLButtonElement
  /** The `ChangeKeptFilter` and the kept assets of the last draw. */
  change: ChangeKeptFilter
  assets: readonly PanelAsset[]
}

const drawnBars = new WeakMap<HTMLElement, FilterBar>()

const ALL_TYPES: FilterOption<''> = { value: '', label: 'All types' }
const ANY_MODEL: FilterOption<''> = { value: '', label: 'Any model' }
const THUMBS: readonly LengthThumb[] = ['min', 'max']
const THUMB_NAMES: Readonly<Record<LengthThumb, string>> = { min: 'Shortest length', max: 'Longest length' }

function createSelect(label: string): HTMLSelectElement {
  const select = document.createElement('select')
  select.className = `${BAR_CLASS}__select`
  select.title = label
  select.setAttribute('aria-label', label)
  return select
}

function createThumb(thumb: LengthThumb): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'range'
  input.className = `${BAR_CLASS}__thumb`
  input.dataset.thumb = thumb
  input.min = '0'
  input.step = '1'
  input.setAttribute('aria-label', THUMB_NAMES[thumb])
  return input
}

function createFind(): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'search'
  input.className = `${BAR_CLASS}__find`
  input.placeholder = 'Id or font name'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.setAttribute('aria-label', 'Find kept assets by id or font name')
  return input
}

function createClear(): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `${BAR_CLASS}__clear`
  button.textContent = 'Clear'
  button.title = 'Clear the filters'
  return button
}

function createBar(change: ChangeKeptFilter, assets: readonly PanelAsset[]): FilterBar {
  const root = span(BAR_CLASS)
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', 'Filters of the kept assets')
  const bar: FilterBar = {
    root,
    kind: createSelect('Type'),
    length: span(`${BAR_CLASS}__length`),
    slider: span(`${BAR_CLASS}__slider`),
    thumbs: { min: createThumb('min'), max: createThumb('max') },
    values: { min: span(VALUE_CLASS), max: span(VALUE_CLASS) },
    note: span(`${BAR_CLASS}__note`),
    model: createSelect('Made by'),
    find: createFind(),
    clear: createClear(),
    change,
    assets,
  }
  bar.slider.append(bar.thumbs.min, bar.thumbs.max)
  bar.length.append(bar.values.min, bar.slider, bar.values.max, bar.note)
  root.append(bar.kind, bar.length, bar.model, bar.find, bar.clear)
  bar.kind.addEventListener('change', () => {
    // The values of its options are '' (All types) and kinds (`kindOptions`).
    const kind = bar.kind.value === '' ? null : bar.kind.value as AssetKind
    bar.change((filter) => filterWithKind(filter, kind, bar.assets))
  })
  // A native range input does not stop at the other thumb: the draw of the
  // new filter puts both thumbs back where `withLengthLimit` stopped them.
  for (const thumb of THUMBS) {
    const input = bar.thumbs[thumb]
    input.addEventListener('input', () => {
      const seconds = Number(input.value)
      const trackMax = Number(input.max)
      bar.change((filter) => withLengthLimit(filter, thumb, seconds, trackMax))
    })
  }
  bar.model.addEventListener('change', () => {
    const model = bar.model.value === '' ? null : bar.model.value
    bar.change((filter) => filter.model === model ? filter : { ...filter, model })
  })
  bar.find.addEventListener('input', () => {
    const text = bar.find.value
    bar.change((filter) => filter.text === text ? filter : { ...filter, text })
  })
  bar.clear.addEventListener('click', () => {
    // Clear hides itself: a focus on it goes to the find field, not to the
    // page.
    if (document.activeElement === bar.clear) bar.find.focus({ preventScroll: true })
    bar.change(() => NO_FILTER)
  })
  drawnBars.set(root, bar)
  return bar
}

/** Gives `select` the options `options`, and selects `value`. Options that
 *  did not change stay, so an open select stays open. */
function renderOptions(select: HTMLSelectElement, options: ReadonlyArray<FilterOption<string>>, value: string): void {
  const drawn = select.options
  const same = drawn.length === options.length && options.every((option, index) => drawn[index].value === option.value && drawn[index].text === option.label)
  if (!same) select.replaceChildren(...options.map((option) => new Option(option.label, option.value)))
  if (select.value !== value) select.value = value
}

function trackPercent(seconds: number, trackMax: number): string {
  return `${trackMax > 0 ? seconds / trackMax * 100 : 0}%`
}

/** Draws the length slider of the clip kind of `filter`, or the note in its
 *  place while Dez reads the lengths, has no clip of the kind, or knows no
 *  length; nothing for a kind with no length. */
function renderLength(bar: FilterBar, assets: readonly PanelAsset[], { filter, lengths }: KeptFilterState): void {
  const { kind } = filter
  bar.length.hidden = !kindHasLength(kind)
  if (!kindHasLength(kind)) return
  const track = lengthTrack(assets, kind, lengths)
  const note = lengthNote(track)
  bar.note.textContent = note ?? ''
  bar.note.hidden = note === null
  for (const part of [bar.slider, bar.values.min, bar.values.max]) part.hidden = note !== null
  bar.length.title = note === null ? unknownLengthsTip(track) ?? '' : ''
  const trackMax = track.maxSeconds
  if (note !== null || trackMax === null) return
  const range = lengthRange(filter, trackMax)
  THUMBS.forEach((thumb, index) => {
    const input = bar.thumbs[thumb]
    const seconds = range[index]
    // The end of the track first: a value past the old end would stop
    // there.
    input.max = String(trackMax)
    input.value = String(seconds)
    input.disabled = trackMax === 0
    input.setAttribute('aria-valuetext', clipLengthText(seconds))
    bar.values[thumb].textContent = clipLengthText(seconds)
  })
  bar.slider.style.setProperty('--from', trackPercent(range[0], trackMax))
  bar.slider.style.setProperty('--to', trackPercent(range[1], trackMax))
  // The two inputs cover each other, and the press goes to the thumb of
  // the top one. Two thumbs at one place move apart only to the side of
  // the thumb on top: the longest length on top near the left end, the
  // shortest length near the right end.
  bar.slider.toggleAttribute('data-min-on-top', range[0] > trackMax / 2)
}

/** Draws the filter bar of the kept assets `assets` as the first part of
 *  the open assets `panel`, with the filter and the clip lengths `state`
 *  of the editor state; none when no asset was kept. A drawn bar takes the
 *  new values in place. The controls ask `change` for a new filter. */
export function renderKeptFilterBar(panel: HTMLElement, assets: readonly PanelAsset[], state: KeptFilterState, change: ChangeKeptFilter): void {
  const drawn = panel.querySelector<HTMLElement>(`:scope > .${BAR_CLASS}`)
  if (assets.length === 0) {
    drawn?.remove()
    return
  }
  const bar = (drawn && drawnBars.get(drawn)) ?? createBar(change, assets)
  bar.change = change
  bar.assets = assets
  const { filter } = state
  // The list of the kept assets goes first when it is new
  // (`renderHiddenPart`).
  if (panel.firstElementChild !== bar.root) panel.prepend(bar.root)
  renderOptions(bar.kind, [ALL_TYPES, ...kindOptions(assets, filter.kind)], filter.kind ?? '')
  renderLength(bar, assets, state)
  const models = modelOptions(assets, filter.kind, filter.model)
  bar.model.hidden = models.length === 0
  renderOptions(bar.model, [ANY_MODEL, ...models], filter.model ?? '')
  if (bar.find.value !== filter.text) bar.find.value = filter.text
  bar.clear.hidden = !isFiltering(filter)
}
