<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useOverlayPress } from '../composables/useOverlayPress'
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

// A press outside the dialog closes the prompt with no answer, as Esc does.
const { onOverlayMouseDown, onOverlayClick } = useOverlayPress(() => answerConfirm(null))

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
</script>

<template>
  <div v-if="confirmRequest" class="dialog-overlay" @mousedown="onOverlayMouseDown" @click="onOverlayClick">
    <div
      class="dialog-box confirm-dialog"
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
          class="dialog-btn confirm-btn--cancel"
          @click="answerConfirm(false)"
        >
          {{ confirmRequest.cancelLabel }}
        </button>
        <button ref="confirmButton" class="dialog-btn dialog-btn--primary confirm-btn--confirm" @click="answerConfirm(true)">
          {{ confirmRequest.confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The overlay, the box, and the buttons are the shared dialog classes of
   AppLayout.vue. */
.confirm-dialog {
  width: min(400px, calc(100vw - 48px));
}

/* A long question (the names of many apps) scrolls inside the dialog, so
   the buttons stay on screen. */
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
</style>
