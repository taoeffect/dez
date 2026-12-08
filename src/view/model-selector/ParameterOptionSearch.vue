<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'
import { Virtualizer } from 'virtua/vue'
import type { OptionValue } from '../../model/providers/modelParameters'
import { searchTerms, textMatches } from '../../model/textSearch'

// The control of a model parameter whose list is too long for a <select>
// (the avatars of a video model: more than a thousand). Closed, it is a
// button with the name of the value that a request sends. Open, it is a
// search field over a virtual list of the options (virtua), which draws
// only the rows in view. The body of the popup scrolls, so the list opens
// in a line of its own under the row, not over the popup. The component has
// two root elements, each one a cell of the grid of the row
// (`.provider-settings-parameter`): the button, then the open list.
const props = defineProps<{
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
const panelId = useId()

const allRows = computed<Row[]>(() => [
  ...(props.defaultEntry ? [{ key: 'default', value: null, label: 'Default' }] : []),
  ...props.options.map((option, index) => ({ key: `option-${index}`, value: option, label: props.labels?.[index] ?? String(option) })),
])

// The rows whose name or value has each word of the search.
const rows = computed(() => {
  const terms = searchTerms(query.value)
  return allRows.value.filter((row) => textMatches(row.value === null ? [row.label] : [row.label, String(row.value)], terms))
})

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
  open.value = true
  query.value = ''
  window.addEventListener('keydown', onWindowKeydown, true)
  document.addEventListener('mousedown', onDocumentMousedown, true)
  void nextTick(() => search.value?.focus())
}

// Gives the focus back to the button when it was in the list, which the
// close removes.
function close() {
  if (!open.value) return
  const hadFocus = panel.value?.contains(document.activeElement) ?? false
  open.value = false
  window.removeEventListener('keydown', onWindowKeydown, true)
  document.removeEventListener('mousedown', onDocumentMousedown, true)
  if (hadFocus) button.value?.focus()
}

onBeforeUnmount(close)

// While the list is open, this listener gets each keydown first (the
// window capture phase runs before the Escape handler of the model
// selector), so Escape closes only the list, not the popup.
function onWindowKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.isComposing) return
  e.preventDefault()
  e.stopImmediatePropagation()
  close()
}

function isInside(target: EventTarget | null): boolean {
  return target instanceof Node && (button.value?.contains(target) === true || panel.value?.contains(target) === true)
}

function onDocumentMousedown(e: MouseEvent) {
  if (!isInside(e.target)) close()
}

// Tab out of the list closes it. A focus loss with no new focused element
// (the window loses the focus) does not.
function onFocusout(e: FocusEvent) {
  if (e.relatedTarget instanceof Node && !isInside(e.relatedTarget)) close()
}

function choose(value: OptionValue | null) {
  emit('choose', value)
  close()
}

// Enter takes the row whose name or value is the typed text, else the
// typed text itself for a list that also takes another text, else the
// first row that matches.
function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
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
    aria-haspopup="listbox"
    :aria-expanded="open"
    :aria-controls="open ? panelId : undefined"
    @click="toggle"
  >
    {{ shownLabel }}
  </button>
  <div v-if="open" :id="panelId" ref="panel" class="option-search-panel" @focusout="onFocusout">
    <input
      ref="search"
      v-model="query"
      class="option-search-field"
      type="text"
      spellcheck="false"
      autocapitalize="off"
      autocomplete="off"
      :placeholder="custom ? 'Search, or type a value' : 'Search'"
      @keydown.enter.prevent="onEnter"
    >
    <!-- The scroll box of the virtual list: `Virtualizer` draws only the
         rows near its visible part. The slot gives one element with a key,
         as virtua needs (ModelPicker.vue). A press keeps the focus in the
         search field. -->
    <div class="option-search-list" role="listbox" @mousedown.prevent>
      <Virtualizer v-slot="{ item: row }" :data="rows">
        <button
          :key="row.key"
          type="button"
          role="option"
          class="option-search-row"
          :class="{ 'option-search-row--active': row.value === null ? value === undefined : row.value === value }"
          :aria-selected="row.value === null ? value === undefined : row.value === value"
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

.option-search-row--active {
  background: var(--color-border);
  font-weight: 500;
}

.option-search-empty {
  padding: 6px 8px;
  font-size: 12px;
  opacity: 0.6;
}
</style>
