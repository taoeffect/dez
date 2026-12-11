<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useOverlayPress } from '../composables/useOverlayPress'
import { closeJobRequest, shownJobRequest } from './jobRequestDialog'

const closeButton = ref<HTMLButtonElement | null>(null)
const promptBlock = ref<HTMLElement | null>(null)
const commandField = ref<HTMLTextAreaElement | null>(null)

// The two kinds of details: the request of a `model_invoke` job, or the
// call text of a job that runs code or a program.
const request = computed(() => (shownJobRequest.value?.kind === 'request' ? shownJobRequest.value : null))
const command = computed(() => (shownJobRequest.value?.kind === 'command' ? shownJobRequest.value : null))

const { onOverlayMouseDown, onOverlayClick } = useOverlayPress(closeJobRequest)

// The textarea of a call text gets the height of its text, from 3 lines up
// to `min(360px, 45vh)`; a longer text scrolls inside it, from its start.
// CSS cannot do it: WebKitGTK 2.42 does not know `field-sizing: content`.
// A 0 height first makes `scrollHeight` the height of the text and the
// padding alone. A line with no wrap can be wider than the box: its
// scrollbar then takes room under the text, which the height adds.
function fitCommandField(field: HTMLTextAreaElement) {
  const style = getComputedStyle(field)
  const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
  const least = 3 * parseFloat(style.lineHeight) + padding + borders
  const most = Math.min(360, 0.45 * window.innerHeight)
  field.style.height = '0px'
  const fit = (height: number) => Math.max(least, Math.min(most, height))
  field.style.height = `${fit(field.scrollHeight + borders)}px`
  const scrollbar = field.offsetHeight - field.clientHeight - borders
  if (scrollbar > 0) field.style.height = `${fit(field.scrollHeight + borders + scrollbar)}px`
  field.scrollTop = 0
}

// `post`: the dialog is in the DOM when this runs, so its button can take
// the focus. The focus goes back to the opener in `closeJobRequest`.
watch(shownJobRequest, (texts) => {
  if (!texts) return
  if (commandField.value) fitCommandField(commandField.value)
  closeButton.value?.focus()
}, { flush: 'post' })

// Esc is not here: only the window handler closes modals on Esc
// (`closeOnEscape` in useKeyboardShortcuts.ts, `dez.ui/closeTopPanel`).
//
// Tab and Shift+Tab move only between the prompt or the call text (which
// take the focus, so the keys can scroll them, and select in the call
// text) and the Close button, so the focus never goes to the popup or the
// editor behind the overlay. From the dialog itself (after a click on its
// text), Tab goes to the first and Shift+Tab to the last.
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  event.preventDefault()
  const stops = [promptBlock.value, commandField.value, closeButton.value].filter((element): element is HTMLElement => element !== null)
  const index = stops.findIndex((element) => element === document.activeElement)
  const next = index < 0
    ? (event.shiftKey ? stops.length - 1 : 0)
    : (index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length
  stops[next]?.focus()
}
</script>

<template>
  <div v-if="shownJobRequest" class="dialog-overlay" @mousedown="onOverlayMouseDown" @click="onOverlayClick">
    <div
      class="dialog-box job-request-dialog"
      :class="{ 'job-request-dialog--command': command !== null }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="job-request-title"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <h2 id="job-request-title" class="job-request-title">{{ shownJobRequest.title }}</h2>
      <div v-if="request" class="job-request-body">
        <p v-if="request.model" class="job-request-model">
          <span class="job-request-label">Model</span>
          <span :title="request.model.tooltip">{{ request.model.name }}</span>
        </p>
        <section class="job-request-section">
          <h3 id="job-request-prompt-label" class="job-request-label">Prompt</h3>
          <pre
            v-if="request.prompt !== null"
            ref="promptBlock"
            class="job-request-prompt"
            tabindex="0"
            aria-labelledby="job-request-prompt-label"
          >{{ request.prompt }}</pre>
          <p v-else class="job-request-muted">The call has no prompt.</p>
        </section>
        <section v-if="request.parameters.length > 0" class="job-request-section">
          <h3 class="job-request-label">Parameters</h3>
          <dl class="job-request-parameters">
            <template v-for="parameter in request.parameters" :key="parameter.name">
              <dt>{{ parameter.name }}</dt>
              <dd>{{ parameter.value }}</dd>
            </template>
          </dl>
        </section>
        <p class="job-request-muted job-request-note">{{ request.note }}</p>
      </div>
      <div v-else-if="command" class="job-request-body">
        <section class="job-request-section">
          <h3 id="job-request-command-label" class="job-request-label">{{ command.heading }}</h3>
          <!-- Read only, not disabled: WebKit lets no one select or copy the
               text of a disabled field. -->
          <textarea
            ref="commandField"
            class="job-request-command"
            readonly
            :value="command.text"
            :wrap="command.wrap ? 'soft' : 'off'"
            spellcheck="false"
            autocomplete="off"
            aria-labelledby="job-request-command-label"
          ></textarea>
        </section>
        <p class="job-request-muted job-request-note">{{ command.note }}</p>
      </div>
      <div class="job-request-actions">
        <button ref="closeButton" class="dialog-btn dialog-btn--primary" @click="closeJobRequest">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The overlay, the box, and the Close button are the shared dialog classes
   of AppLayout.vue. */
.job-request-dialog {
  width: min(560px, calc(100vw - 48px));
  font-size: 13px;
  line-height: 18px;
}

/* Code and command lines are long: the box is wider for them. */
.job-request-dialog--command {
  width: min(720px, calc(100vw - 48px));
}

.job-request-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

/* The prompt scrolls in its own box. The body scrolls too, for a long list
   of parameters in a low window, so the Close button stays on screen. A
   scroll box clips on both axes: the side padding gives room to the focus
   outline of the full-width prompt or call text, and the negative margin
   keeps the text in line with the title. */
.job-request-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  margin: 12px -3px 0;
  padding: 0 3px;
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

.job-request-prompt:focus-visible,
.job-request-command:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* The call text keeps its lines; its height is set by `fitCommandField`,
   and the user can drag it taller. */
.job-request-command {
  width: 100%;
  box-sizing: border-box;
  flex-shrink: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-tab-bar);
  color: var(--color-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
  line-height: 18px;
  tab-size: 2;
  resize: vertical;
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
</style>
