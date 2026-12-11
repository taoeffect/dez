<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'
import sbp from '@sbp/sbp'
import { debounce } from 'turtledash'
import type { ConversationSearchOutcome, ConversationSearchResult } from '../../model/persistence/types'
import { modelRefKey } from '../../model/chat/modelRef'
import { countOf } from '../../utils/countText'
import { REPORT_ADVICE, errorText, rawErrorText } from '../../utils/errorText'
import { giveFocusBack } from '../focusBack'
import { modelLabel } from '../modelLabel'
import { useModelState } from '../modelState'

const { modelDisplayNames } = useModelState()

const emit = defineEmits<{
  close: []
}>()

const conversations = ref<ConversationSearchResult[]>([])
// Count of all saved conversations for the header. Every search returns it
// alongside the filtered results (it's query-independent), and it's kept
// current on delete.
const totalCount = ref(0)
const search = ref('')
const sortMode = ref<'recent' | 'alphabetical'>('recent')
const loading = ref(false)
const error = ref<string | null>(null)
const pendingDeleteId = ref<string | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)

// The element that had the focus before the panel opened. It gets the
// focus back when the panel closes, so the user can go on typing.
let opener: Element | null = null

// Monotonic id per search call so a slow older search can't overwrite the
// results of a newer one after typing.
let searchSeq = 0

const sortedConversations = computed(() => {
  return [...conversations.value].sort((a, b) => {
    if (sortMode.value === 'alphabetical') {
      return displayTitle(a).localeCompare(displayTitle(b))
    }
    return b.updatedAt - a.updatedAt
  })
})

// Each row with the names of its header model, the same names as the agent
// role pills. They come from the live provider configs and model cache, so a
// provider rename or a model refresh updates the open panel. The tooltip is
// the raw `provider/model` key, which is what history search matches, not
// the names (`src/model/persistence/search.ts`).
const rows = computed(() => sortedConversations.value.map((conversation) => ({
  conversation,
  model: conversation.model
    ? { key: modelRefKey(conversation.model), ...modelLabel(conversation.model, modelDisplayNames.value) }
    : null,
})))

// Full-text search over saved conversations through the model boundary. The
// selector logs failures and returns an empty outcome, so no error UI is
// driven from here.
async function runSearch() {
  const seq = ++searchSeq
  const { total, results } = await sbp('dez.model/conversations/search', search.value) as ConversationSearchOutcome
  if (seq !== searchSeq) return
  totalCount.value = total
  conversations.value = results
}

// Keystroke path: debounced so fast typing coalesces into one search, and no
// loading flag so the Refresh button doesn't flicker on every keystroke.
const debouncedSearch = debounce(() => {
  void runSearch()
}, 150)

watch(search, () => {
  debouncedSearch()
})

// The search takes the focus, so the user can type it at once.
onMounted(() => {
  opener = document.activeElement
  searchInput.value?.focus({ preventScroll: true })
  void loadConversations()
})

onBeforeUnmount(() => {
  debouncedSearch.clear()
})

onUnmounted(() => {
  giveFocusBack(opener)
})

// Mount/Refresh path: same search plus the loading flag and error UI. The
// catch is defensive only — search failures are handled in the model layer.
async function loadConversations() {
  loading.value = true
  error.value = null
  try {
    await runSearch()
  } catch (e) {
    console.error('Failed to load history:', e)
    error.value = errorText(`Dez could not load the saved conversations, because of an error that it did not expect. Click Refresh to try again. ${REPORT_ADVICE}`, rawErrorText(e))
  } finally {
    loading.value = false
  }
}

function displayTitle(conversation: ConversationSearchResult): string {
  return conversation.title.trim() || 'Untitled conversation'
}

function formatDate(ms: number): string {
  if (!ms) return 'Unknown date'
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(ms))
}

// The tooltip of the mark of a compacted conversation. A compaction can
// leave a long conversation with one message, so the row must tell where
// the rest went. It tells the rule of `messageCount` (summaries.ts): the
// notes of Dez 0.61.0 also give the number of the messages of the user
// that they left out, which counts. It names no saved history: a
// compaction of Dez 0.61.0, or one whose save failed, has none.
function compactedTitle(count: number): string {
  const times = count === 1 ? 'once' : countOf(count, 'time')
  return `Dez compacted this conversation ${times}: notes of the work took the place of its earlier messages and replies. Of those, the message count includes only the messages of yours that the notes quote or count.`
}

// The editor shows the opened conversation, so it gets the focus, also
// when another element had the focus before the panel opened; the close
// leaves the focus there (`giveFocusBack`). The panel closes first: the
// editor takes no focus while a panel is open.
async function openConversation(id: string) {
  const tab = await sbp('dez.model/tabs/openConversation', id)
  if (!tab) return
  emit('close')
  sbp('dez.editor/focus')
}

function requestDelete(id: string) {
  pendingDeleteId.value = id
}

function cancelDelete() {
  pendingDeleteId.value = null
}

// A delete that failed keeps the row: the conversation is still there, and
// the controller's toast tells why.
async function confirmDelete(id: string) {
  const deleted = await sbp('dez.controller/deleteConversation', id) as boolean
  pendingDeleteId.value = null
  if (!deleted) return
  conversations.value = conversations.value.filter((conversation) => conversation.id !== id)
  totalCount.value = Math.max(0, totalCount.value - 1)
}

function onOverlayClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('history-overlay')) {
    emit('close')
  }
}
</script>

<template>
  <div class="history-overlay" @click="onOverlayClick">
    <div class="history-modal">
      <div class="history-header">
        <div>
          <h2>Conversation History</h2>
          <p>{{ totalCount }} saved conversations</p>
        </div>
        <button class="history-close" title="Close (Esc)" @click="emit('close')">×</button>
      </div>

      <div class="history-toolbar">
        <input
          ref="searchInput"
          v-model="search"
          type="text"
          class="history-search"
          placeholder="Search title, model, or content…"
        />
        <select v-model="sortMode" class="history-sort" title="Sort conversations">
          <option value="recent">Newest first</option>
          <option value="alphabetical">Alphabetical</option>
        </select>
        <button class="history-refresh" :disabled="loading" @click="loadConversations">
          {{ loading ? 'Loading…' : 'Refresh' }}
        </button>
      </div>

      <p v-if="error" class="history-error">{{ error }}</p>

      <div v-if="loading && !conversations.length" class="history-empty">
        Loading history…
      </div>
      <div v-else-if="!rows.length" class="history-empty">
        {{ search.trim() ? 'No matching conversations.' : 'No saved conversations yet.' }}
      </div>
      <ul v-else class="history-list">
        <li
          v-for="{ conversation, model } in rows"
          :key="conversation.id"
          class="history-row"
          @click="openConversation(conversation.id)"
        >
          <template v-if="pendingDeleteId === conversation.id">
            <div class="history-confirm" @click.stop>
              <div>
                <strong>Delete {{ displayTitle(conversation) }}?</strong>
                <span>This cannot be undone.</span>
              </div>
              <div class="history-confirm-actions">
                <button class="history-confirm-btn history-confirm-btn--danger" @click="confirmDelete(conversation.id)">
                  Delete
                </button>
                <button class="history-confirm-btn" @click="cancelDelete">Cancel</button>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="history-row-main">
              <div class="history-row-title-line">
                <h3>{{ displayTitle(conversation) }}</h3>
                <span class="history-row-date">{{ formatDate(conversation.updatedAt || conversation.createdAt) }}</span>
              </div>
              <div class="history-row-meta">
                <span v-if="model" class="history-row-model" :title="model.key">
                  <span class="history-row-model-name">{{ model.modelName }}</span>
                  <span v-if="model.providerName" class="history-row-model-provider">{{ model.providerName }}</span>
                </span>
                <span v-else>No model</span>
                <span class="history-row-count">{{ countOf(conversation.messageCount, 'message') }}</span>
                <span v-if="conversation.compactions > 0" class="history-row-compacted" :title="compactedTitle(conversation.compactions)">compacted ×{{ conversation.compactions }}</span>
              </div>
              <!-- Snippet segments render on a single line: a newline between
                   them would become a stray space between adjacent segments. -->
              <p v-if="conversation.snippet" class="history-row-preview">
                <template v-for="(segment, i) in conversation.snippet" :key="i"><mark v-if="segment.match" class="history-row-mark">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template>
              </p>
              <p v-else class="history-row-preview">{{ conversation.preview || 'No preview available.' }}</p>
            </div>
            <button
              class="history-row-trash"
              title="Delete conversation"
              @click.stop="requestDelete(conversation.id)"
            >
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M2.5 3.5h7m-5.5 0V2.5a.5.5 0 01.5-.5h2a.5.5 0 01.5.5V3.5m-3 0v6a.5.5 0 00.5.5h4a.5.5 0 00.5-.5v-6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
          </template>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.history-overlay {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
}

.history-modal {
  width: min(860px, calc(100vw - 48px));
  height: min(720px, calc(100vh - 48px));
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  overflow: hidden;
}

.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--color-border);
}

.history-header h2 {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}

.history-header p {
  font-size: 12px;
  opacity: 0.55;
  margin: 2px 0 0;
}

.history-close {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text);
  font-size: 18px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.5;
  transition: opacity 0.15s;
}

.history-close:hover {
  opacity: 1;
}

.history-toolbar {
  display: flex;
  gap: 8px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--color-border);
}

.history-search {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  font-family: inherit;
  outline: none;
}

.history-search:focus {
  border-color: var(--color-text);
}

.history-sort {
  padding: 7px 30px 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E") no-repeat right 10px center;
  color: var(--color-text);
  color-scheme: dark light;
  font-size: 13px;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
}

.history-sort option {
  background: var(--color-bg);
  color: var(--color-text);
}

.history-refresh,
.history-confirm-btn {
  padding: 7px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s;
}

.history-refresh:hover,
.history-confirm-btn:hover {
  background: var(--color-border);
}

.history-refresh:disabled {
  cursor: default;
  opacity: 0.5;
}

.history-error {
  margin: 12px 20px 0;
  font-size: 12px;
  color: #f44336;
  /* The details of the error show as a paragraph of their own. */
  white-space: pre-line;
}

.history-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  opacity: 0.55;
}

.history-list {
  list-style: none;
  margin: 0;
  padding: 8px 12px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.history-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.1s;
}

.history-row:hover {
  background: var(--color-border);
}

.history-row-main {
  flex: 1;
  min-width: 0;
}

.history-row-title-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.history-row-title-line h3 {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-row-date {
  flex-shrink: 0;
  font-size: 11px;
  opacity: 0.55;
}

.history-row-meta {
  display: flex;
  gap: 10px;
  margin-top: 3px;
  font-size: 11px;
  opacity: 0.6;
}

/* A long model name ends in an ellipsis; the message count never shrinks. */
.history-row-model {
  display: flex;
  gap: 5px;
  min-width: 0;
}

.history-row-model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-row-model-provider {
  flex-shrink: 0;
  opacity: 0.75;
}

.history-row-model-provider::before {
  content: '·';
  margin-right: 5px;
}

.history-row-count {
  flex-shrink: 0;
}

/* An inset outline, not a border, so that the mark makes its line no
   taller than the lines of the other rows. */
.history-row-compacted {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 4px;
  box-shadow: inset 0 0 0 1px currentColor;
}

.history-row-preview {
  margin: 7px 0 0;
  font-size: 12px;
  line-height: 1.4;
  opacity: 0.75;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

/* Translucent amber so highlighted terms read on both theme backgrounds
   without needing a dedicated accent variable. */
.history-row-mark {
  background: rgba(255, 190, 60, 0.35);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}

.history-row-trash {
  opacity: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  padding: 3px;
  border-radius: 4px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.1s, color 0.1s;
}

.history-row:hover .history-row-trash {
  opacity: 0.6;
}

.history-row-trash:hover {
  opacity: 1 !important;
  color: #f44336;
}

.history-confirm {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.history-confirm strong,
.history-confirm span {
  display: block;
}

.history-confirm strong {
  font-size: 13px;
  font-weight: 600;
}

.history-confirm span {
  margin-top: 2px;
  font-size: 12px;
  opacity: 0.6;
}

.history-confirm-actions {
  display: flex;
  gap: 6px;
}

.history-confirm-btn--danger {
  color: #f44336;
  border-color: #f44336;
}

.history-confirm-btn--danger:hover {
  background: rgba(244, 67, 54, 0.15);
}
</style>
