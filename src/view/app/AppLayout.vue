<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import sbp from "@sbp/sbp";
import { useKeyboardShortcuts } from "../composables/useKeyboardShortcuts";
import { useModelState } from "../modelState";
import ThreadEditor from "../thread/ThreadEditor.vue";
import SettingsView from "../settings/SettingsView.vue";
import ModelSelector from "../model-selector/ModelSelector.vue";
import JobsButton from "../thread/JobsButton.vue";
import JobRequestDialog from "../thread/JobRequestDialog.vue";
import SubmitButton from "../thread/SubmitButton.vue";
import IncognitoButton from "../thread/IncognitoButton.vue";
import UsageLabel from "../thread/UsageLabel.vue";
import TabBar from "../tabs/TabBar.vue";
import HistoryPanel from "../history/HistoryPanel.vue";
import HelpView from "../help/HelpView.vue";
import ToastContainer from "../toast/ToastContainer.vue";
import ConfirmDialog from "../confirm/ConfirmDialog.vue";
import { shortcutKeyText } from "../../model/shortcuts";

useKeyboardShortcuts();
const { settings, shortcuts } = useModelState();

// Native file drops are off except on Linux (tauri.linux.conf.json; see run()
// in src-tauri/src/lib.rs), so on macOS a file dragged in from the desktop
// reaches the page as HTML5 drag events. The editor takes the ones over its
// text (`filePasteAndDrop`).
// Anywhere else the webview could open the dropped file in place of the
// app, so a file drag that no handler took is refused here.
function refuseFileDrag(event: DragEvent) {
  if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  if (event.type === "dragover") event.dataTransfer.dropEffect = "none";
}

// How many pixels the right end of the bottom bar (the jobs tag, Submit,
// the incognito mask, and Help) can still grow before the bar is too
// narrow for its content, as the column of the usage label goes down to
// nothing first (`.bottom-bar`); below 0 when the bar is too narrow
// already. The jobs tag takes its short form by it (JobsButton.vue).
const barEl = ref<HTMLElement | null>(null);
const barEndEl = ref<HTMLElement | null>(null);
const barRoom = ref(Infinity);

function measureBarRoom() {
  const bar = barEl.value;
  const start = bar?.firstElementChild;
  if (!bar || !start || !barEndEl.value) return;
  const style = getComputedStyle(bar);
  const inside = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  barRoom.value = inside - 2 * parseFloat(style.columnGap) - start.getBoundingClientRect().width - barEndEl.value.getBoundingClientRect().width;
}

// The bar, the model picker at its start, and its end.
const barObserver = new ResizeObserver(measureBarRoom);

onMounted(() => {
  window.addEventListener("dragover", refuseFileDrag);
  window.addEventListener("drop", refuseFileDrag);
  const start = barEl.value?.firstElementChild;
  if (barEl.value && start && barEndEl.value) {
    for (const element of [barEl.value, start, barEndEl.value]) barObserver.observe(element);
  }
});
onUnmounted(() => {
  window.removeEventListener("dragover", refuseFileDrag);
  window.removeEventListener("drop", refuseFileDrag);
  barObserver.disconnect();
});
</script>

<template>
  <div class="app-layout">
    <header class="tab-bar">
      <TabBar />
      <div class="tab-bar-actions">
        <button
          class="tab-bar-btn"
          :title="`History (${shortcutKeyText(shortcuts, 'history')})`"
          @click="sbp('dez.model/settings/historyOpen')"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M7 2a5 5 0 105 5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
            <path d="M7 4.5V7l1.8 1.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M10.8 1.8V5H7.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button
          class="tab-bar-btn"
          :title="`Settings (${shortcutKeyText(shortcuts, 'settings')})`"
          @click="sbp('dez.model/settings/open', 'general')"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M7 9a2 2 0 100-4 2 2 0 000 4z" fill="currentColor"/>
            <path d="M13 8.5l-1.3-.7a4.8 4.8 0 000-1.6L13 5.5l-1-1.7-1.4.4a4.7 4.7 0 00-1.4-.8L9 2H7l-.2 1.4a4.7 4.7 0 00-1.4.8L4 3.8 3 5.5l1.3.7a4.8 4.8 0 000 1.6L3 8.5l1 1.7 1.4-.4c.4.3.9.6 1.4.8L7 12h2l.2-1.4c.5-.2 1-.5 1.4-.8l1.4.4 1-1.7z" stroke="currentColor" stroke-width="1" fill="none"/>
          </svg>
        </button>
      </div>
    </header>
    <main class="main-content">
      <ThreadEditor />
    </main>
    <footer ref="barEl" class="bottom-bar">
      <ModelSelector />
      <UsageLabel />
      <div ref="barEndEl" class="bottom-bar-end">
        <JobsButton :bar-room="barRoom" />
        <SubmitButton />
        <IncognitoButton v-if="settings.incognitoOption" />
        <!-- `mousedown.prevent` keeps the focus and the caret where they are. -->
        <button
          class="help-button"
          title="Help"
          aria-label="Help"
          @mousedown.prevent
          @click="sbp('dez.model/settings/helpOpen')"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.2"/>
            <path d="M6.1 6.3a1.9 1.9 0 1 1 2.7 1.7c-.5.25-.8.6-.8 1.2v.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="8" cy="11.4" r=".8" fill="currentColor"/>
          </svg>
        </button>
      </div>
    </footer>

    <HistoryPanel v-if="settings.historyOpen" @close="sbp('dez.model/settings/historyClose')" />
    <SettingsView v-if="settings.settingsOpen" />
    <HelpView v-if="settings.helpOpen" />
    <JobRequestDialog />
    <ConfirmDialog />
    <ToastContainer area="app-global" />
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  --bottom-bar-height: 28px;
  /* ToastContainer keeps its toasts above this inset, so a sticky error
     toast never covers the bottom bar and its Submit/Stop button. */
  --toast-inset-bottom: var(--bottom-bar-height);
}

.tab-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  padding: 0 8px;
  background-color: var(--color-tab-bar);
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
  user-select: none;
  -webkit-user-select: none;
}

.tab-bar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tab-bar-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text);
  opacity: 0.4;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.15s;
}

.tab-bar-btn:hover {
  opacity: 0.8;
}

.tab-bar-btn--active {
  opacity: 0.7;
}

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background-color: var(--color-bg);
}

/* Three columns: the model picker, the usage label (`UsageLabel.vue`: the
   token count, the cost, and the money limit), and the jobs tag
   (`JobsButton.vue`, only while the tab has open jobs), Submit, the
   incognito mask, and Help.
   The two side columns share the free space, so the label stays in the
   middle of the bar, also when Submit turns into the narrower Stop. A side
   column is never narrower than its content, so a long model name does not
   wrap: it pushes the label to the right. Only the column of the label can
   get narrower than its content (`minmax(0, auto)`): in a bar with too
   little room the label hides its parts, then the jobs tag takes its short
   form (`barRoom`), and Submit stays in view. */
.bottom-bar {
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr);
  justify-items: start;
  align-items: center;
  gap: 8px;
  height: var(--bottom-bar-height);
  padding: 0 3px 0 8px;
  background-color: var(--color-tab-bar);
  border-top: 1px solid var(--color-border);
  flex-shrink: 0;
}

/* The jobs tag, Submit, the incognito mask, and Help at the right end of
   the bar, in the last column whatever the middle column holds. */
.bottom-bar-end {
  grid-column: 3;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 4px;
}

/* As the gear of ModelSelector.vue at the other end of the bar. */
.help-button {
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text);
  opacity: 0.4;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: opacity 0.15s;
}

.help-button:hover {
  opacity: 0.8;
}
</style>

<!-- The look of the dialogs over the whole window that this layout mounts:
     the confirm prompt (ConfirmDialog.vue) and the request dialog of a job
     (JobRequestDialog.vue). Each dialog sets the width of its box. Not
     scoped, because a parent's scoped styles do not reach elements inside a
     child component. -->
<style>
/* Above Settings (100) and History (90), below the toasts (120). Of two
   open dialogs, the one later in the template above shows on top: the
   confirm prompt over the job request dialog. */
.dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
}

/* A column no taller than the window: a long part scrolls inside the box,
   so the buttons stay on screen. */
.dialog-box {
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 48px);
  padding: 20px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  outline: none;
}

.dialog-btn {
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

.dialog-btn:not(.dialog-btn--primary):hover {
  background: var(--color-border);
}

/* The primary button (the confirm button of the prompt, Close of the job
   request dialog): the text and background colors swapped, which reads
   well in both themes. */
.dialog-btn--primary {
  border-color: var(--color-text);
  background: var(--color-text);
  color: var(--color-bg);
  font-weight: 500;
}

.dialog-btn--primary:hover {
  opacity: 0.85;
}

.dialog-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
