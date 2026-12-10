<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import sbp from '@sbp/sbp'
import { confirmRequest } from '../confirm/request'
import { useModelState } from '../modelState'
import { CANCEL_ALL_JOBS_QUESTION, jobRowTexts, jobsTagTexts } from './jobsLabel'

const { activeTabId, activeTabOpenJobs, modelDisplayNames } = useModelState()

const tag = computed(() => jobsTagTexts(activeTabOpenJobs.value))

// The popup of the jobs. It cancels the jobs of the tab that was active
// when it opened (`popupTabId`, null while it is closed), and closes when
// the active tab changes, or when the tab has no open job left.
const areaEl = ref<HTMLElement | null>(null)
const popupTabId = ref<string | null>(null)

// The time of the rows. A 1 s timer moves it while the popup is open, so
// the times of the jobs that run count on; nothing ticks while it is
// closed.
const now = ref(0)
let ticker: ReturnType<typeof setInterval> | undefined

const rows = computed(() => activeTabOpenJobs.value.map((job) => jobRowTexts(job, now.value, modelDisplayNames.value)))

function openPopup(): void {
  popupTabId.value = activeTabId.value
  now.value = Date.now()
  ticker = setInterval(() => { now.value = Date.now() }, 1000)
}

function closePopup(): void {
  popupTabId.value = null
  clearInterval(ticker)
  ticker = undefined
}

function togglePopup(): void {
  if (popupTabId.value) closePopup()
  else openPopup()
}

// One job asks nothing: its row tells what a cancel does.
function cancelJob(id: string): void {
  if (popupTabId.value) sbp('dez.stream/cancelJobs', popupTabId.value, [id])
}

// The popup stays open under the question (`onMousedownOutside`,
// `onKeydown`), so that "Keep Jobs" leaves the list in view.
async function cancelAll(): Promise<void> {
  const tabId = popupTabId.value
  if (!tabId) return
  const confirmed = await sbp('dez.ui/confirm', { message: CANCEL_ALL_JOBS_QUESTION, confirmLabel: 'Cancel Jobs', cancelLabel: 'Keep Jobs' }) as boolean
  if (confirmed) sbp('dez.stream/cancelJobs', tabId, 'all')
}

// A press in the confirm prompt of Cancel All is not a press outside.
function onMousedownOutside(event: MouseEvent): void {
  if (popupTabId.value && !confirmRequest.value && !areaEl.value?.contains(event.target as Node)) closePopup()
}

// On `document` in the capture phase, as the popups of ModelSelector.vue:
// the open popup takes Escape before the editor and the global shortcut
// handler, which would else close find or stop the stream. The confirm
// prompt of Cancel All takes its own Escape (useKeyboardShortcuts.ts).
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !popupTabId.value || confirmRequest.value) return
  event.stopPropagation()
  closePopup()
}

watch(activeTabId, () => {
  if (popupTabId.value) closePopup()
})

watch(() => activeTabOpenJobs.value.length === 0, (none) => {
  if (none && popupTabId.value) closePopup()
})

onMounted(() => {
  document.addEventListener('mousedown', onMousedownOutside)
  document.addEventListener('keydown', onKeydown, true)
})

onUnmounted(() => {
  document.removeEventListener('mousedown', onMousedownOutside)
  document.removeEventListener('keydown', onKeydown, true)
  clearInterval(ticker)
})
</script>

<template>
  <!-- Only while the active tab has open jobs. The popup is next to the tag,
       out of any box that cuts its content. -->
  <div v-if="activeTabOpenJobs.length > 0" ref="areaEl" class="jobs-area">
    <!-- `mousedown.prevent` (here and on each button of the popup) keeps the
         focus and the caret where they are. -->
    <button
      type="button"
      class="jobs-tag"
      :class="{ 'jobs-tag--running': tag.running }"
      :title="tag.tooltip"
      aria-haspopup="dialog"
      :aria-expanded="popupTabId !== null"
      @mousedown.prevent
      @click="togglePopup"
    >
      <span class="jobs-tag__dot" aria-hidden="true" />
      <span>{{ tag.text }}</span>
    </button>
    <div v-if="popupTabId" class="jobs-popup" role="dialog" aria-label="Open jobs">
      <div class="jobs-popup__header">Open jobs</div>
      <ul class="jobs-popup__list">
        <li
          v-for="row in rows"
          :key="row.id"
          class="jobs-popup__job"
          :data-job-id="row.id"
          :data-state="row.state"
        >
          <div class="jobs-popup__facts">
            <div class="jobs-popup__line">
              <span class="jobs-popup__title">{{ row.title }}</span>
              <span class="jobs-popup__id">{{ row.id }}</span>
              <span v-if="row.time" class="jobs-popup__time" :title="row.timeTooltip">{{ row.time }}</span>
            </div>
            <!-- The tool, the model, and how the call begins, on one line
                 that ends in "…" when it does not fit. -->
            <div class="jobs-popup__call">
              <span class="jobs-popup__tool">{{ row.tool }}</span><span v-if="row.model" :title="row.model.tooltip"> · {{ row.model.name }}</span><span v-if="row.label" class="jobs-popup__label" :title="row.label">{{ row.label }}</span>
            </div>
            <div
              class="jobs-popup__status"
              :class="{ 'jobs-popup__status--running': row.state === 'running', 'jobs-popup__status--error': row.error }"
              :title="row.statusTooltip"
            >{{ row.status }}</div>
          </div>
          <button
            type="button"
            class="jobs-popup__cancel"
            :title="row.cancelTooltip"
            :aria-label="row.cancelLabel"
            @mousedown.prevent
            @click="cancelJob(row.id)"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
              <path d="M2 2l6 6M8 2l-6 6" />
            </svg>
          </button>
        </li>
      </ul>
      <div class="jobs-popup__footer">
        <button type="button" class="jobs-popup__cancel-all" @mousedown.prevent @click="cancelAll">Cancel All</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.jobs-area {
  position: relative;
  display: flex;
  flex-shrink: 0;
}

/* A rounded tag, with the border and the font of Submit (SubmitButton.vue)
   next to it. The dot has the accent color while a job runs. */
.jobs-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: border-color 0.15s;
}

.jobs-tag:hover,
.jobs-tag[aria-expanded='true'] {
  border-color: var(--color-muted);
}

.jobs-tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-muted);
}

.jobs-tag--running .jobs-tag__dot {
  background: var(--color-accent);
}

/* Over the right end of the bar, with the look of the money limit popup
   (UsageLabel.vue). A tab can have up to `MAX_OPEN_JOBS` jobs, so the list
   scrolls. */
.jobs-popup {
  position: absolute;
  bottom: 100%;
  right: 0;
  display: flex;
  flex-direction: column;
  width: 320px;
  max-height: min(480px, 70vh);
  margin-bottom: 10px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.2);
  color: var(--color-text);
  font-size: 13px;
  z-index: 50;
}

.jobs-popup__header {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  opacity: 0.5;
  padding: 8px 12px 4px;
}

.jobs-popup__list {
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.jobs-popup__job {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-top: 1px solid var(--color-border);
  line-height: 1.4;
}

.jobs-popup__job:first-child {
  border-top: none;
}

.jobs-popup__facts {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.jobs-popup__line {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.jobs-popup__title {
  font-weight: 600;
}

.jobs-popup__id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
  opacity: 0.6;
}

/* Digits of one width, so a time that counts on does not shake. */
.jobs-popup__time {
  margin-left: auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  opacity: 0.7;
}

.jobs-popup__call,
.jobs-popup__status {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.jobs-popup__label {
  margin-left: 8px;
  opacity: 0.6;
}

.jobs-popup__status {
  opacity: 0.75;
}

.jobs-popup__status--running {
  color: color-mix(in srgb, var(--color-accent) 60%, var(--color-text));
  opacity: 1;
}

.jobs-popup__status--error {
  color: var(--color-error);
  opacity: 1;
}

/* Dim until a hover, as the other icon buttons of the bottom bar. */
.jobs-popup__cancel {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  opacity: 0.45;
  cursor: pointer;
  transition: opacity 0.15s, background-color 0.15s;
}

.jobs-popup__cancel:hover {
  opacity: 0.9;
  background: var(--color-tab-bar);
}

.jobs-popup__footer {
  display: flex;
  justify-content: flex-end;
  padding: 6px 8px;
  border-top: 1px solid var(--color-border);
}

.jobs-popup__cancel-all {
  height: 22px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s;
}

.jobs-popup__cancel-all:hover {
  border-color: var(--color-muted);
}
</style>
