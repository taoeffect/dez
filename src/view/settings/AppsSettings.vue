<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import sbp from '@sbp/sbp'
import { MANIFEST_FILE, MANIFEST_MAX_BYTES } from '../../model/tools/appManifest'
import { appSizeText, type AppListRow, type ManifestProblem } from '../../model/tools/appsTool'
import { byteSizeText } from '../../utils/byteSize'
import { explainedError } from '../../utils/errorText'
import { appDeleteQuestion } from '../apps/appFacts'
import { APP_KIND_ICON_SHAPES } from '../apps/appIcon'
import { TRASH_ICON_SHAPES } from '../editor/svgIcon'

// Settings › Apps: the apps of the user and the built-in apps
// (`dez.controller/apps/list`), each with Open Folder, and a trash for an
// app of the user. The list loads each time the section opens, and again
// after a delete: a model can change the apps at any time.

const KIND_LABELS = { script: 'Script', ui: 'UI' } as const

const PROBLEM_TEXTS: Record<ManifestProblem, string> = {
  missing: `It has no ${MANIFEST_FILE}, so Dez does not know what it is. Ask a model to repair the app.`,
  unreadable: `Dez does not read its ${MANIFEST_FILE}: it is no plain file of at most ${byteSizeText(MANIFEST_MAX_BYTES)}. Ask a model to repair the app.`,
  invalid: `Its ${MANIFEST_FILE} is not valid. Ask a model to repair the app.`,
}

// Null until the first list loads, and after a list that failed.
const rows = ref<AppListRow[] | null>(null)
const loadError = ref<string | null>(null)
// Whether a delete runs, from the "Yes" of the prompt to the new list.
const deleting = ref(false)

// "Your apps" always shows, also with no app; "Built-in apps" only shows
// when Dez finds its built-in apps.
const groups = computed(() => [
  { id: 'own', title: 'Your apps', builtIn: false, rows: rows.value?.filter((row) => !row.builtIn) ?? [] },
  { id: 'built-in', title: 'Built-in apps', builtIn: true, rows: rows.value?.filter((row) => row.builtIn) ?? [] },
].filter((group) => !group.builtIn || group.rows.length > 0))

// "Your apps": its title, and its list, which a delete changes.
let ownTitle: HTMLElement | null = null
let ownList: HTMLElement | null = null

function setOwnTitle(element: unknown): void {
  ownTitle = element instanceof HTMLElement ? element : null
}

function setOwnList(element: unknown): void {
  ownList = element instanceof HTMLElement ? element : null
}

// The one control of a list that failed.
const tryAgainButton = ref<HTMLButtonElement | null>(null)

async function load(): Promise<void> {
  loadError.value = null
  try {
    rows.value = await sbp('dez.controller/apps/list') as AppListRow[]
  } catch (error) {
    // The controller has logged the failure.
    rows.value = null
    loadError.value = explainedError(error).message
  }
}

onMounted(load)

function iconOf(row: AppListRow) {
  return APP_KIND_ICON_SHAPES['kind' in row.manifest ? row.manifest.kind : 'unknown']
}

function openFolder(name: string): void {
  void sbp('dez.controller/openAppFolder', { app: name })
}

// The trash of the app of the user at `index` of "Your apps": a prompt, the
// delete, and the list again. The focus stays in the list: on the trash of
// the row that is now at `index`, else of the row before it, else on the
// title of the group. A list that failed shows only Try Again, which gets
// the focus. The prompt gives the focus back to the trash when it closes,
// before the delete ends, so the focus moves after the new list.
async function deleteApp(name: string, index: number): Promise<void> {
  if (!await sbp('dez.ui/confirm', { message: appDeleteQuestion(name) })) return
  deleting.value = true
  try {
    await sbp('dez.controller/apps/delete', name)
  } catch {
    // The controller has logged the failure and shown a toast. A delete
    // that failed can have deleted a part of the files: the new list shows
    // what is left.
  }
  await load()
  deleting.value = false
  await nextTick()
  if (loadError.value !== null) {
    tryAgainButton.value?.focus()
    return
  }
  const trashes = ownList?.querySelectorAll<HTMLButtonElement>('.app-trash') ?? []
  const next = trashes.length > 0 ? trashes[Math.min(index, trashes.length - 1)] : ownTitle
  next?.focus()
}
</script>

<template>
  <div class="settings-section apps-settings">
    <p class="settings-hint apps-intro">
      An app is a small program that a model makes for you with its <code>apps</code> tool. A UI
      app is a page that you use in a conversation. A script app is code that a model runs for a
      task.
    </p>

    <div v-if="loadError !== null" class="apps-failed" role="alert">
      <p class="settings-error">{{ loadError }}</p>
      <button ref="tryAgainButton" class="settings-btn settings-btn--sm" @click="load()">Try Again</button>
    </div>

    <p v-else-if="rows === null" class="settings-hint" role="status">Loading the apps…</p>

    <template v-else>
      <div
        v-for="group in groups"
        :key="group.id"
        class="settings-card-group"
        :data-group="group.id"
        role="group"
        :aria-labelledby="`apps-${group.id}-title`"
      >
        <h3
          :id="`apps-${group.id}-title`"
          :ref="group.builtIn ? undefined : setOwnTitle"
          class="settings-title settings-card-title apps-group-title"
          tabindex="-1"
        >
          {{ group.title }}
        </h3>
        <p v-if="group.builtIn" class="settings-hint apps-group-hint">
          They come with Dez. A model can run them and read their code, but no one can change or
          delete them.
        </p>
        <p v-if="group.rows.length === 0" class="settings-card apps-empty">
          No apps yet. To make one, ask a model in a conversation, for example: “Make an app that
          trims the silence at the start of a clip.”
        </p>
        <ul v-else :ref="group.builtIn ? undefined : setOwnList" class="settings-card apps-list">
          <li v-for="(row, index) in group.rows" :key="row.name" class="settings-card-row app-row" :data-app="row.name">
            <span class="app-tile" :class="{ 'app-tile--quiet': row.builtIn || 'problem' in row.manifest }" aria-hidden="true">
              <svg viewBox="0 0 16 16">
                <component :is="tag" v-for="([tag, attributes], shape) in iconOf(row)" :key="shape" v-bind="attributes" />
              </svg>
            </span>
            <div class="settings-card-text">
              <div class="app-title">
                <span class="settings-card-label app-name">{{ row.name }}</span>
                <span v-if="'kind' in row.manifest" class="app-kind">{{ KIND_LABELS[row.manifest.kind] }}</span>
              </div>
              <p v-if="'problem' in row.manifest" class="app-problem">{{ PROBLEM_TEXTS[row.manifest.problem] }}</p>
              <p v-else-if="row.manifest.description === ''" class="settings-hint app-description app-description--none">No description.</p>
              <p v-else class="settings-hint app-description" :title="row.manifest.description">{{ row.manifest.description }}</p>
            </div>
            <span class="app-size">{{ appSizeText(row.size) }}</span>
            <div class="app-actions">
              <button
                class="settings-btn settings-btn--sm app-open"
                :aria-label="`Open Folder of the app ${row.name}`"
                @click="openFolder(row.name)"
              >
                <svg class="app-open-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 4.5A1.5 1.5 0 013.5 3h2.4l1.5 1.6h5.1A1.5 1.5 0 0114 6.1v5.4a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                </svg>
                Open Folder
              </button>
              <!-- A built-in app keeps the place of the trash, so that the
                   buttons of all rows line up. -->
              <span v-if="row.builtIn" class="app-trash-place" aria-hidden="true" />
              <button
                v-else
                class="app-trash"
                :aria-label="`Delete the app ${row.name}`"
                :title="`Delete the app ${row.name}`"
                :disabled="deleting"
                @click="deleteApp(row.name, index)"
              >
                <svg viewBox="0 0 12 12" aria-hidden="true">
                  <component :is="tag" v-for="([tag, attributes], shape) in TRASH_ICON_SHAPES" :key="shape" v-bind="attributes" />
                </svg>
              </button>
            </div>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>

<style scoped>
.apps-intro code {
  font-size: 11px;
}

.apps-failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

/* A group title gets the focus only from the code, after the last app of
   the group is deleted: no ring for a focus that no key gave. */
.apps-group-title:focus {
  outline: none;
}

/* The hint of a group starts at the title and at the text of the rows. */
.apps-group-hint {
  padding: 0 14px 2px;
}

.apps-empty {
  padding: 12px 14px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-muted);
}

.apps-list {
  list-style: none;
}

/* The tile, the text, the size, and the buttons. The size and the buttons
   have fixed widths, so that they line up in all rows of both groups. */
.app-row {
  grid-template-columns: 32px minmax(0, 1fr) 76px max-content;
  gap: 0 14px;
}

/* The symbol of an app of the user is in the accent color. A built-in app
   and an app whose manifest has a problem are quiet. */
.app-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent);
}

.app-tile--quiet {
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  color: var(--color-muted);
}

.app-tile svg {
  width: 18px;
  height: 18px;
}

.app-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.app-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-kind {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--color-text) 8%, transparent);
  color: var(--color-muted);
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

/* At most two lines; the tooltip has the whole description. */
.app-description {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.app-description--none {
  font-style: italic;
}

.app-problem {
  font-size: 12px;
  line-height: 1.4;
  color: var(--color-error);
}

.app-size {
  font-size: 12px;
  color: var(--color-muted);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.app-actions {
  display: flex;
  align-items: stretch;
  gap: 6px;
}

.app-open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.app-open-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.app-trash,
.app-trash-place {
  width: 30px;
  flex-shrink: 0;
}

/* An icon button in the frame of `.settings-btn`. It is red under the
   pointer, as the trash of the card of an app. */
.app-trash {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--color-muted);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.app-trash svg {
  width: 14px;
  height: 14px;
}

.app-trash:hover:not(:disabled) {
  border-color: var(--color-error-fill);
  background: var(--color-error-fill);
  color: #fff;
}

.app-trash:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
