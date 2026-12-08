<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { Virtualizer, type VirtualizerHandle } from 'virtua/vue'
import type { OptionValue } from '../../model/providers/modelParameters'
import { searchTerms, textMatches } from '../../model/textSearch'
import { useDropdownDismiss } from '../composables/useDropdownDismiss'

// The control of a model parameter whose list is too long for a <select>
// (the avatars of a video model: more than a thousand). Closed, it is a
// button with the name of the value that a request sends. Open, it is a
// search field over a virtual list of the options (virtua), which draws
// only the rows in view. The body of the popup scrolls, so the list opens
// in a line of its own under the row, not over the popup. The component has
// two root elements, each one a cell of the grid of the row
// (`.provider-settings-parameter`): the button, then the open list.
const props = defineProps<{
  // The name of the parameter, which screen readers tell.
  label: string
  options: readonly OptionValue[]
  // The name of each option, in the order of `options`. Missing: the value.
  labels?: readonly string[]
  // The value that a request sends now; undefined when it sends none.
  value: OptionValue | undefined
  // The list has a "Default" entry (a parameter with no default of its own).
  defaultEntry: boolean
  // The parameter also takes a text that the list does not hold: Enter
  // takes the typed text when no option has it.
  custom: boolean
}>()

// null: no value of the user.
const emit = defineEmits<{
  (e: 'choose', value: OptionValue | null): void
}>()

interface Row {
  key: string
  value: OptionValue | null
  label: string
}

const open = ref(false)
const query = ref('')
const button = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const virtualizer = ref<VirtualizerHandle>()
const listId = useId()
// The index in `rows` of the row that ArrowDown and ArrowUp reach; -1: none.
const activeIndex = ref(-1)
const { show, close, onFocusout } = useDropdownDismiss({ open, button, panel })

const allRows = computed<Row[]>(() => [
  ...(props.defaultEntry ? [{ key: 'default', value: null, label: 'Default' }] : []),
  ...props.options.map((option, index) => ({ key: `option-${index}`, value: option, label: props.labels?.[index] ?? String(option) })),
])

// The rows whose name or value has each word of the search.
const rows = computed(() => {
  const terms = searchTerms(query.value)
  return allRows.value.filter((row) => textMatches(row.value === null ? [row.label] : [row.label, String(row.value)], terms))
})

const activeRow = computed<Row | undefined>(() => rows.value[activeIndex.value])

// virtua keeps the active row drawn when a scroll moves it far out of view:
// `aria-activedescendant` of the search field names its element.
const keptRows = computed(() => activeIndex.value < 0 ? undefined : [activeIndex.value])

function rowId(row: Row): string {
  return `${listId}-${row.key}`
}

function isChosen(row: Row): boolean {
  return row.value === null ? props.value === undefined : row.value === props.value
}

const shownLabel = computed(() => {
  const { value } = props
  if (value === undefined) return 'Default'
  const index = props.options.indexOf(value)
  return index < 0 ? String(value) : props.labels?.[index] ?? String(value)
})

function toggle() {
  if (open.value) {
    close()
    return
  }
  query.value = ''
  activeIndex.value = -1
  show()
  void nextTick(() => search.value?.focus())
}

function choose(value: OptionValue | null) {
  emit('choose', value)
  close()
}

// ArrowDown and ArrowUp move the active row, and keep the focus in the
// search field (the combobox pattern of ARIA). With no active row, the
// first press goes to the first or the last row.
function moveActive(e: KeyboardEvent, step: 1 | -1) {
  if (e.isComposing) return
  e.preventDefault()
  const last = rows.value.length - 1
  if (last < 0) return
  const from = activeIndex.value
  const next = from < 0 ? (step > 0 ? 0 : last) : Math.min(Math.max(from + step, 0), last)
  activeIndex.value = next
  virtualizer.value?.scrollToIndex(next, { align: 'nearest' })
}

// Enter takes the active row. With none, it takes the row whose name or
// value is the typed text, else the typed text itself for a list that also
// takes another text, else the first row that matches.
function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  if (activeRow.value) {
    choose(activeRow.value.value)
    return
  }
  const typed = query.value.trim()
  const exact = typed === '' ? undefined : rows.value.find((row) => row.label === typed || (row.value !== null && String(row.value) === typed))
  if (exact) choose(exact.value)
  else if (props.custom && typed !== '') choose(typed)
  else if (rows.value[0]) choose(rows.value[0].value)
}
</script>

<template>
  <button
    ref="button"
    type="button"
    class="option-search-button"
    :title="shownLabel"
    :aria-label="`${label}: ${shownLabel}`"
    aria-haspopup="listbox"
    :aria-expanded="open"
    :aria-controls="open ? listId : undefined"
    @click="toggle"
  >
    {{ shownLabel }}
  </button>
  <div v-if="open" ref="panel" class="option-search-panel" @focusout="onFocusout">
    <input
      ref="search"
      v-model="query"
      class="option-search-field"
      type="text"
      role="combobox"
      aria-expanded="true"
      aria-autocomplete="list"
      :aria-controls="listId"
      :aria-activedescendant="activeRow ? rowId(activeRow) : undefined"
      :aria-label="`Search ${label}`"
      spellcheck="false"
      autocapitalize="off"
      autocomplete="off"
      :placeholder="custom ? 'Search, or type a value' : 'Search'"
      @input="activeIndex = -1"
      @keydown.enter.prevent="onEnter"
      @keydown.down="moveActive($event, 1)"
      @keydown.up="moveActive($event, -1)"
    >
    <!-- The scroll box of the virtual list: `Virtualizer` draws only the
         rows near its visible part. The slot gives one element with a key,
         as virtua needs (ModelPicker.vue). A press keeps the focus in the
         search field. The root element of `Virtualizer` takes the
         attributes of the listbox, so that "No match" is outside it. -->
    <div class="option-search-list" @mousedown.prevent>
      <Virtualizer
        :id="listId"
        ref="virtualizer"
        v-slot="{ item: row, index }"
        :data="rows"
        :keep-mounted="keptRows"
        role="listbox"
        :aria-label="label"
      >
        <button
          :id="rowId(row)"
          :key="row.key"
          type="button"
          role="option"
          class="option-search-row"
          :class="{ 'option-search-row--chosen': isChosen(row), 'option-search-row--active': index === activeIndex }"
          :aria-selected="isChosen(row)"
          :title="row.label"
          tabindex="-1"
          @click="choose(row.value)"
        >
          {{ row.label }}
        </button>
      </Virtualizer>
      <div v-if="rows.length === 0" class="option-search-empty">No match</div>
    </div>
  </div>
</template>

<style scoped>
/* The look of the select of a parameter (ProviderSettingsPopup.vue), with
   the same arrow. */
.option-search-button {
  width: 110px;
  box-sizing: border-box;
  padding: 4px 24px 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background-color: var(--color-bg);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  color: var(--color-text);
  font-size: 13px;
  font-family: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  outline: none;
}

.option-search-button:focus,
.option-search-button[aria-expanded="true"] {
  border-color: var(--color-text);
}

/* A line of its own, as wide as the row, which takes no width of its own:
   the popup does not get wider when the list opens. */
.option-search-panel {
  grid-column: 1 / -1;
  width: 0;
  min-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.option-search-field {
  box-sizing: border-box;
  width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background-color: var(--color-bg);
  color: var(--color-text);
  font-size: 13px;
  font-family: inherit;
  outline: none;
}

.option-search-field:focus {
  border-color: var(--color-text);
}

.option-search-list {
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  padding: 2px;
}

/* `pointer-events`: virtua sets `pointer-events: none` on the box around
   the rows while the list scrolls (ModelPicker.vue), so the rows set it
   back to take a click soon after a scroll. */
.option-search-row {
  display: block;
  width: 100%;
  padding: 4px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  font-family: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  pointer-events: auto;
}

.option-search-row:hover {
  background: var(--color-border);
}

.option-search-row--chosen {
  background: var(--color-border);
  font-weight: 500;
}

/* The row of ArrowDown and ArrowUp, which Enter takes: a ring, as the
   chosen row already has the background of a row under the pointer. */
.option-search-row--active {
  box-shadow: inset 0 0 0 1px var(--color-text);
}

.option-search-empty {
  padding: 6px 8px;
  font-size: 12px;
  opacity: 0.6;
}
</style>
