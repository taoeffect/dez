<script setup lang="ts">
import { ref, watch } from 'vue'
import { closeJobRequest, shownJobRequest } from './jobRequestDialog'

const closeButton = ref<HTMLButtonElement | null>(null)
const promptBlock = ref<HTMLElement | null>(null)

// Whether the last press started on the overlay itself, as in
// ConfirmDialog.vue: a drag that selects text of the prompt and ends
// outside the dialog does not close it.
let pressOnOverlay = false

// `post`: the dialog is in the DOM when this runs, so its button can take
// the focus. The focus goes back to the opener in `closeJobRequest`.
watch(shownJobRequest, (texts) => {
  if (texts) closeButton.value?.focus()
}, { flush: 'post' })

// Esc is not here: only the window handler closes modals on Esc
// (`closeOnEscape` in useKeyboardShortcuts.ts, `dez.ui/closeTopPanel`).
//
// Tab and Shift+Tab move only between the prompt (which takes the focus,
// so the keys can scroll it) and the Close button, so the focus never goes
// to the popup or the editor behind the overlay. From the dialog itself
// (after a click on its text), Tab goes to the first and Shift+Tab to the
// last.
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  event.preventDefault()
  const stops = [promptBlock.value, closeButton.value].filter((element): element is HTMLElement => element !== null)
  const index = stops.findIndex((element) => element === document.activeElement)
  const next = index < 0
    ? (event.shiftKey ? stops.length - 1 : 0)
    : (index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length
  stops[next]?.focus()
}

function onOverlayMouseDown(event: MouseEvent) {
  pressOnOverlay = event.target === event.currentTarget
}

function onOverlayClick(event: MouseEvent) {
  if (pressOnOverlay && event.target === event.currentTarget) closeJobRequest()
  pressOnOverlay = false
}
</script>

<template>
  <div v-if="shownJobRequest" class="job-request-overlay" @mousedown="onOverlayMouseDown" @click="onOverlayClick">
    <div
      class="job-request-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="job-request-title"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <h2 id="job-request-title" class="job-request-title">{{ shownJobRequest.title }}</h2>
      <div class="job-request-body">
        <p v-if="shownJobRequest.model" class="job-request-model">
          <span class="job-request-label">Model</span>
          <span :title="shownJobRequest.model.tooltip">{{ shownJobRequest.model.name }}</span>
        </p>
        <section class="job-request-section">
          <h3 id="job-request-prompt-label" class="job-request-label">Prompt</h3>
          <pre
            v-if="shownJobRequest.prompt !== null"
            ref="promptBlock"
            class="job-request-prompt"
            tabindex="0"
            aria-labelledby="job-request-prompt-label"
          >{{ shownJobRequest.prompt }}</pre>
          <p v-else class="job-request-muted">The call has no prompt.</p>
        </section>
        <section v-if="shownJobRequest.parameters.length > 0" class="job-request-section">
          <h3 class="job-request-label">Parameters</h3>
          <dl class="job-request-parameters">
            <template v-for="parameter in shownJobRequest.parameters" :key="parameter.name">
              <dt>{{ parameter.name }}</dt>
              <dd>{{ parameter.value }}</dd>
            </template>
          </dl>
        </section>
        <p class="job-request-muted job-request-note">{{ shownJobRequest.note }}</p>
      </div>
      <div class="job-request-actions">
        <button ref="closeButton" class="job-request-btn" @click="closeJobRequest">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* At the z-index of the confirm prompt: above Settings (100) and History
   (90), below the toasts (120). The confirm prompt comes after this dialog
   in AppLayout.vue, so a prompt shows over it. */
.job-request-overlay {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
}

.job-request-dialog {
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  padding: 20px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  outline: none;
  font-size: 13px;
  line-height: 18px;
}

.job-request-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

/* The prompt scrolls in its own box. The body scrolls too, for a long list
   of parameters in a low window, so the Close button stays on screen. */
.job-request-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  margin-top: 12px;
  overflow-y: auto;
}

.job-request-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.job-request-model {
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow-wrap: anywhere;
}

/* The text color at the opacity of the quiet texts of UsageLabel.vue:
   `--color-muted` is too faint for 12 px text on the light theme. */
.job-request-label {
  color: var(--color-text);
  opacity: 0.65;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
}

.job-request-prompt {
  flex-shrink: 0;
  max-height: min(320px, 40vh);
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-tab-bar);
  font-family: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
}

.job-request-prompt:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.job-request-parameters {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 2px 16px;
}

.job-request-parameters dt {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
}

.job-request-parameters dd {
  min-width: 0;
  overflow-wrap: anywhere;
}

.job-request-muted {
  color: var(--color-text);
  opacity: 0.65;
}

.job-request-note {
  font-size: 12px;
  line-height: 16px;
}

.job-request-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 20px;
}

/* The one button, drawn as the default button of the confirm prompt. */
.job-request-btn {
  min-width: 72px;
  padding: 6px 14px;
  border: 1px solid var(--color-text);
  border-radius: 6px;
  background: var(--color-text);
  color: var(--color-bg);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.15s;
}

.job-request-btn:hover {
  opacity: 0.85;
}

.job-request-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
