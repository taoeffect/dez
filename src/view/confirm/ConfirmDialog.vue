<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { giveFocusBack } from '../focusBack'
import { answerConfirm, answerDefault, confirmMessage, confirmRequest } from './request'

const checkboxInput = ref<HTMLInputElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const confirmButton = ref<HTMLButtonElement | null>(null)

// A text that follows the checkbox is drawn again when the box changes:
// the computed reads the state that the message function reads.
const message = computed(() => (confirmRequest.value ? confirmMessage(confirmRequest.value) : ''))

// The element that had the focus before the prompt opened. It gets the
// focus back when the prompt closes, so the user can go on typing.
let opener: Element | null = null

// Whether the last press started on the overlay itself. A drag that starts
// in the dialog (a text selection) and ends outside it also gives the
// overlay a click; only a press that started outside closes the prompt,
// with no answer, as Esc does.
let pressOnOverlay = false

// `post`: the dialog is in the DOM when this runs, so its default button
// can take the focus. A prompt that takes the place of an open one keeps
// the first opener.
watch(confirmRequest, (request, previous) => {
  if (request) {
    if (!previous) opener = document.activeElement
    const defaultButton = request.defaultButton === 'cancel' ? cancelButton : confirmButton
    defaultButton.value?.focus()
  } else {
    giveFocusBack(opener)
    opener = null
  }
}, { flush: 'post' })

// Esc is not here: only the window handler closes modals on Esc
// (`closeOnEscape` in useKeyboardShortcuts.ts).
//
// Enter on a button clicks that button. Enter anywhere else in the dialog
// (on the checkbox, or after a click on its text) picks the default
// button, the one that had the focus when the prompt opened
// (`ConfirmOptions.defaultButton`). Tab and Shift+Tab move only between
// the controls of the dialog, in their order on screen (the checkbox, then
// the buttons), so the focus never goes to the editor behind the overlay;
// from anywhere else they go to the default button. A prompt with no
// checkbox and no cancel button keeps the focus on its one button (the
// refs of the others are null). Space on the checkbox toggles it, as in
// any form.
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault()
    answerDefault()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const stops = [checkboxInput.value, cancelButton.value, confirmButton.value].filter((element) => element !== null)
    const at = stops.findIndex((element) => element === document.activeElement)
    if (at === -1) {
      const defaultButton = confirmRequest.value?.defaultButton === 'cancel' ? cancelButton : confirmButton
      defaultButton.value?.focus()
      return
    }
    stops[(at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length].focus()
  }
}

function onCheckboxChange(event: Event) {
  const checkbox = confirmRequest.value?.checkbox
  if (checkbox && event.target instanceof HTMLInputElement) checkbox.checked.value = event.target.checked
}

function onOverlayMouseDown(event: MouseEvent) {
  pressOnOverlay = event.target === event.currentTarget
}

function onOverlayClick(event: MouseEvent) {
  if (pressOnOverlay && event.target === event.currentTarget) answerConfirm(null)
  pressOnOverlay = false
}
</script>

<template>
  <div v-if="confirmRequest" class="confirm-overlay" @mousedown="onOverlayMouseDown" @click="onOverlayClick">
    <div
      class="confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-describedby="confirm-message"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <p id="confirm-message" class="confirm-message" aria-live="polite">{{ message }}</p>
      <label v-if="confirmRequest.checkbox" class="confirm-checkbox">
        <input
          ref="checkboxInput"
          type="checkbox"
          :checked="confirmRequest.checkbox.checked.value"
          @change="onCheckboxChange"
        />
        {{ confirmRequest.checkbox.label }}
      </label>
      <div class="confirm-actions">
        <button
          v-if="confirmRequest.cancelLabel !== null"
          ref="cancelButton"
          class="confirm-btn confirm-btn--cancel"
          @click="answerConfirm(false)"
        >
          {{ confirmRequest.cancelLabel }}
        </button>
        <button ref="confirmButton" class="confirm-btn confirm-btn--confirm" @click="answerConfirm(true)">
          {{ confirmRequest.confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Above Settings (100) and History (90), below the toasts (120). */
.confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
}

/* A long question (the names of many apps) scrolls inside the dialog, so
   the buttons stay on screen. */
.confirm-dialog {
  display: flex;
  flex-direction: column;
  width: min(400px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  padding: 20px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  outline: none;
}

.confirm-message {
  min-height: 0;
  overflow-y: auto;
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.confirm-checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  font-size: 13px;
  cursor: pointer;
}

.confirm-checkbox input {
  margin: 0;
  accent-color: var(--color-accent);
  cursor: pointer;
}

.confirm-checkbox input:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}

.confirm-btn {
  min-width: 72px;
  padding: 6px 14px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-text);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s, opacity 0.15s;
}

.confirm-btn--cancel:hover {
  background: var(--color-border);
}

/* The default button: the text and background colors swapped, which reads
   well in both themes. */
.confirm-btn--confirm {
  border-color: var(--color-text);
  background: var(--color-text);
  color: var(--color-bg);
  font-weight: 500;
}

.confirm-btn--confirm:hover {
  opacity: 0.85;
}

.confirm-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
