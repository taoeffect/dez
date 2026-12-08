<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import sbp from '@sbp/sbp'
import { useModelState } from '../modelState'
import { modelRefKey } from '../../model/chat/modelRef'
import { effectiveRequest, type ModelInfo, type ProviderSettingsDescriptor } from '../../model/providers'
import { lyricsHowTo } from '../../model/providers/clipText'
import {
  effectiveParameterValues,
  MAX_CUSTOM_VALUE_LENGTH,
  nearestRangeValue,
  parameterTakes,
  rangeLimitsText,
  shownParameters,
  type ModelParameter,
  type OptionsParameter,
  type OptionValue,
  type ParameterValue,
  type RangeParameter,
  type SwitchParameter,
} from '../../model/providers/modelParameters'
import { toggleRows, toggleValue } from '../../model/providers/modelToggles'
import { TOOLS_SETTING_KEY } from '../../model/providers/toolsSetting'
import { requestParts } from '../../model/chat/incognito'
import { MODEL_SETTINGS_MIN_HEIGHT, MODEL_SETTINGS_SIZE_DEFAULT } from '../../model/modelSettingsSize'
import PickerHandles from './PickerHandles.vue'
import ParameterOptionSearch from './ParameterOptionSearch.vue'
import ProviderSettingsSwitch from './ProviderSettingsSwitch.vue'
import { usePickerResize } from './pickerResize'

const { activeModel, activeTabIncognito, settings } = useModelState()

// The user's size of the panel (`pickerResize.ts`), one for every model. A
// stored `maxHeight` of null is no limit, which the drag code reads as
// `Infinity`: then the panel is as tall as the room of the window allows.
const panel = ref<HTMLElement | null>(null)
const { shownSize, room, startResize } = usePickerResize(panel, {
  storedSize: () => {
    const size = settings.value.modelSettingsSize
    return { width: size.width, maxHeight: size.maxHeight ?? Infinity }
  },
  min: { width: MODEL_SETTINGS_SIZE_DEFAULT.width, maxHeight: MODEL_SETTINGS_MIN_HEIGHT },
  noLimitAtRoomTop: true,
  save: (size) => sbp('dez.model/settings/setBoxSize', 'modelSettings', size),
})

// The content sets the width (`width: max-content` of the root), so that
// each label shows in full; the user's width is only a floor. In CSS a
// `min-width` over the `max-width` wins, so `min-width` gets the shown
// width, which the room already made smaller, never the stored one.
const panelStyle = computed(() => ({
  minWidth: `${shownSize.value.width}px`,
  maxWidth: room.value ? `${room.value.width}px` : undefined,
  maxHeight: Number.isFinite(shownSize.value.maxHeight) ? `${shownSize.value.maxHeight}px` : undefined,
}))

// Display name + the toggles that apply to the active model, read through
// the provider selector boundary (handles unknown/invalid provider ids by
// returning null) instead of importing the model registry into the view.
const descriptor = computed(() => {
  const providerId = activeModel.value?.providerId
  if (!providerId) return null
  return sbp('dez.provider/settingsDescriptor', providerId, activeModel.value?.modelId ?? '') as
    ProviderSettingsDescriptor | null
})

const providerName = computed(
  () => descriptor.value?.name ?? activeModel.value?.providerId ?? '',
)

// The toggles that apply to the active model (`modelToggles` and
// `toggleRows` in model/providers/modelToggles.ts): a model that takes no
// chat request gets none. A toggle that does not show keeps its stored
// value, as the values are per provider. An unknown provider (no
// descriptor) gets no rows.
const settingDefs = computed(() => (descriptor.value ? toggleRows(descriptor.value) : []))

function settingValue(key: string, defaultValue: boolean): boolean {
  const providerId = activeModel.value?.providerId
  if (!providerId) return defaultValue
  return toggleValue({ key, default: defaultValue }, settings.value.providerSettings[providerId])
}

function toggleSetting(key: string, defaultValue: boolean) {
  const providerId = activeModel.value?.providerId
  if (!providerId) return
  sbp('dez.model/settings/setProviderSetting', providerId, key, !settingValue(key, defaultValue))
}

// An incognito tab sends no Dez tools (`requestParts`), whatever the Tools
// toggle of the provider says: in such a tab the row shows off, with a note,
// and takes no click. The stored value stays, for the other tabs.
const toolsLeftOut = computed(() => !requestParts({ incognito: activeTabIncognito.value }).dezTools)

function leftOut(key: string): boolean {
  return key === TOOLS_SETTING_KEY && toolsLeftOut.value
}

// What the model cache knows of the active model, so it changes with the
// provider's model list.
const cachedModel = computed(() => {
  const model = activeModel.value
  return model ? sbp('dez.model/modelCache/model', model.providerId, model.modelId) as ModelInfo | null : null
})

// What a request to the active model can set (the length of a clip, a
// voice): only media models have parameters.
const parameters = computed(() => cachedModel.value?.parameters ?? [])

// Whether the popup has a value to set: a toggle or a parameter. A model
// with only a hint has nothing to reset.
const hasValues = computed(() => settingDefs.value.length > 0 || parameters.value.length > 0)

// Lyrics are a part of the message and not a parameter (`clipText` in
// model/providers/clipText.ts), so no row sets them. For a model that
// takes lyrics, the popup tells how to write them.
const lyricsHint = computed(() => {
  const lyrics = cachedModel.value?.text?.lyrics
  return lyrics ? lyricsHowTo(lyrics) : null
})

// An upscale model changes one image (it makes it larger, or removes its
// background, for example) and takes no text (`upscale` in
// model/providers/types.ts), which a message does not show, so the popup
// tells it.
const inputHint = computed(() => {
  const model = cachedModel.value
  if (!model || effectiveRequest(model) !== 'upscale') return null
  return 'This model changes an image (for example, it makes the image larger, or removes its background). It takes one image (pasted, or named with @id); the text of the message is not sent.'
})

// The values that the user chose for the active model.
const chosenValues = computed(() => {
  const model = activeModel.value
  return model ? settings.value.modelParameters[modelRefKey(model)] : undefined
})

// The value that a request sends for each parameter now: the user's value,
// else the parameter's default. A parameter with neither has no entry, and
// so has one that does not take effect.
const parameterValues = computed(() => effectiveParameterValues(parameters.value, chosenValues.value))

// The rows of the parameters that take effect with these values: a
// parameter that takes effect only with a value of another one
// (`shownWhen`) shows only then. A hidden row keeps the value of the user.
const shownRows = computed(() => shownParameters(parameters.value, chosenValues.value))

// A list with more options than this gets a search field and a virtual
// list (`ParameterOptionSearch.vue`) in place of a <select>: a native list
// of a thousand avatars is slow to open and to scroll through.
const SELECT_MAX_OPTIONS = 200

function hasSearchList(parameter: ModelParameter): boolean {
  return 'options' in parameter && parameter.options.length > SELECT_MAX_OPTIONS
}

// The tooltip of a label: the help of the provider's docs, and the rule
// of a parameter that a request needs.
function labelTitle(parameter: ModelParameter): string | undefined {
  const parts = [parameter.help, parameter.required ? 'A request needs a value of this parameter.' : undefined]
  return parts.filter((part) => part !== undefined).join('\n\n') || undefined
}

// A text of the user has the limit of its parameter (none when the
// provider tells none); the id or the name of a thing of the provider has
// the limit of such a text (`MAX_CUSTOM_VALUE_LENGTH`).
function textMaxLength(parameter: OptionsParameter): number | undefined {
  return parameter.text ? parameter.text.maxLength : MAX_CUSTOM_VALUE_LENGTH
}

// The example of the provider, else what the empty field means: a list's
// field waits for another value, and a text field with no list stands for
// the provider's own default.
function textPlaceholder(parameter: OptionsParameter): string {
  return parameter.text?.placeholder ?? (parameter.options.length > 0 ? 'Type a value' : 'Default')
}

function rangeTitle(parameter: RangeParameter): string | undefined {
  const limits = rangeLimitsText(parameter)
  return limits === '' ? undefined : `A value ${limits}`
}

// The search list of a list with `custom` gives the typed text as it is,
// so it is checked as the text field's (`chooseText`).
function chooseSearchedOption(parameter: OptionsParameter, value: OptionValue | null) {
  awaitingText.delete(parameter.name)
  if (value === null || parameterTakes(parameter, value)) setParameter(parameter.name, value)
}

// null removes the user's value.
function setParameter(name: string, value: ParameterValue | null) {
  const model = activeModel.value
  if (model) sbp('dez.model/settings/setModelParameter', { providerId: model.providerId, modelId: model.modelId }, name, value)
}

// The option values of a <select> are the indexes into the parameter's
// options, so that a number option stays a number (a DOM value is text).
// Two entries are no option: "Default", of a parameter with no default of
// its own, and "Other…", of a parameter that also takes a text that its
// list does not hold (`custom`).
const DEFAULT_ENTRY = -1
const OTHER_ENTRY = -2

// The parameters whose "Other…" entry the user picked, and typed no text
// for yet. Nothing is stored for them until a text comes, so this is a
// state of the open popup only.
const awaitingText = reactive(new Set<string>())

// A model switch under the open popup (a tab switch) must not open the
// text field of a parameter of the new model that has the same name. The
// rows of a media model come from its API docs: the panel loads them when
// it opens, and when the model under it changes. The cache shows the new
// rows when the load ends.
watch(() => activeModel.value && modelRefKey(activeModel.value), () => {
  awaitingText.clear()
  const model = activeModel.value
  if (model) void sbp('dez.controller/modelCache/loadDocs', { providerId: model.providerId, modelId: model.modelId })
}, { immediate: true })

function selectEntry(parameter: OptionsParameter): number {
  if (awaitingText.has(parameter.name)) return OTHER_ENTRY
  const value = parameterValues.value[parameter.name]
  if (value === undefined) return DEFAULT_ENTRY
  const index = parameter.options.findIndex((option) => option === value)
  if (index >= 0) return index
  return parameter.custom ? OTHER_ENTRY : DEFAULT_ENTRY
}

// A parameter that takes only a text (no list) always has its text field;
// one with a list has it while its select shows "Other…".
function showsTextField(parameter: OptionsParameter): boolean {
  return parameter.custom === true && (parameter.options.length === 0 || selectEntry(parameter) === OTHER_ENTRY)
}

// The value of the parameter when its list does not hold it, else no text.
function customText(parameter: OptionsParameter): string {
  const value = parameterValues.value[parameter.name]
  return typeof value === 'string' && !parameter.options.includes(value) ? value : ''
}

function chooseOption(parameter: OptionsParameter, event: Event) {
  const select = event.target as HTMLSelectElement
  const entry = Number(select.value)
  if (entry !== OTHER_ENTRY) {
    awaitingText.delete(parameter.name)
    setParameter(parameter.name, entry >= 0 ? parameter.options[entry] : null)
    return
  }
  awaitingText.add(parameter.name)
  // The text field is in the row of the select, and Vue draws it in the
  // next tick.
  const row = select.closest('[data-parameter]')
  void nextTick(() => row?.querySelector<HTMLElement>('.provider-settings-text')?.focus())
}

// A text is the value, with no space around it. An empty field removes a
// value that was a text, and the select then shows what a request sends
// (the default, or the option that the user chose before "Other…"). The
// field is a <textarea> for a text of lines.
function chooseText(parameter: OptionsParameter, event: Event) {
  const input = event.target as HTMLInputElement | HTMLTextAreaElement
  const text = input.value.trim()
  awaitingText.delete(parameter.name)
  if (text !== '') {
    if (parameterTakes(parameter, text)) setParameter(parameter.name, text)
  } else if (customText(parameter) !== '') {
    setParameter(parameter.name, null)
  }
  // Vue writes the field only when the bound value changes, so the text
  // that was typed (with its spaces, or one that the parameter does not
  // take) would stay.
  input.value = customText(parameter)
}

function rangeText(parameter: RangeParameter): string {
  const value = parameterValues.value[parameter.name]
  return value === undefined ? '' : String(value)
}

// An empty field removes the user's value. Any other number becomes the
// nearest one that the range takes.
function chooseNumber(parameter: RangeParameter, event: Event) {
  const input = event.target as HTMLInputElement
  const typed = input.value.trim() === '' ? Number.NaN : Number(input.value)
  setParameter(parameter.name, Number.isFinite(typed) ? nearestRangeValue(parameter, typed) : null)
  // Vue writes the field only when the bound value changes. It does not
  // when the new value is the old one (a second number over the range), so
  // the typed text would stay.
  input.value = rangeText(parameter)
}

function switchIsOn(parameter: SwitchParameter): boolean {
  return parameterValues.value[parameter.name] === true
}

// Only a value that differs from the default is stored, as for the
// provider toggles. A switch with no default is off, and then the request
// has no field for it.
function toggleSwitch(parameter: SwitchParameter) {
  const on = !switchIsOn(parameter)
  setParameter(parameter.name, on === (parameter.default ?? false) ? null : on)
}

// Resets the toggles that show and the active model's parameters.
function resetToDefaults() {
  const model = activeModel.value
  if (!model) return
  awaitingText.clear()
  sbp('dez.model/settings/resetProviderSettings', model.providerId, settingDefs.value.map((def) => def.key), model.modelId)
}
</script>

<template>
  <div ref="panel" class="provider-settings-popup" :style="panelStyle">
    <template v-if="activeModel && (hasValues || lyricsHint || inputHint)">
      <div class="provider-settings-body">
        <template v-if="settingDefs.length > 0">
          <div class="provider-settings-header">{{ providerName }}</div>
          <div class="provider-settings-rows">
            <ProviderSettingsSwitch
              v-for="def in settingDefs"
              :key="def.key"
              :label="def.label"
              :on="!leftOut(def.key) && settingValue(def.key, def.default)"
              :disabled="leftOut(def.key)"
              :note="leftOut(def.key) ? 'An incognito tab sends no Dez tools.' : undefined"
              @toggle="toggleSetting(def.key, def.default)"
            />
          </div>
        </template>
        <template v-if="parameters.length > 0">
          <div class="provider-settings-header">Model Parameters</div>
          <div class="provider-settings-rows">
            <template v-for="parameter in shownRows" :key="parameter.name">
              <!-- A <div> for a long list: a click in its open list would
                   else also click the first control of a <label>, its
                   button, and close the list. -->
              <component
                :is="hasSearchList(parameter) ? 'div' : 'label'"
                v-if="'options' in parameter || 'min' in parameter"
                class="provider-settings-parameter"
                :data-parameter="parameter.name"
              >
                <!-- The help of a row is plain text of the provider's docs:
                     a tooltip, never HTML. -->
                <span
                  class="provider-settings-label"
                  :class="{ 'provider-settings-label--required': parameter.required }"
                  :title="labelTitle(parameter)"
                >{{ parameter.label }}</span>
                <ParameterOptionSearch
                  v-if="'options' in parameter && hasSearchList(parameter)"
                  :label="parameter.label"
                  :options="parameter.options"
                  :labels="parameter.optionLabels"
                  :value="parameterValues[parameter.name] as OptionValue | undefined"
                  :default-entry="parameter.default === undefined"
                  :custom="parameter.custom === true"
                  @choose="chooseSearchedOption(parameter, $event)"
                />
                <template v-else-if="'options' in parameter">
                  <select
                    v-if="parameter.options.length > 0"
                    class="provider-settings-value provider-settings-select"
                    :value="selectEntry(parameter)"
                    @change="chooseOption(parameter, $event)"
                  >
                    <option v-if="parameter.default === undefined" :value="DEFAULT_ENTRY">Default</option>
                    <option v-for="(option, index) in parameter.options" :key="index" :value="index">{{ parameter.optionLabels?.[index] ?? option }}</option>
                    <option v-if="parameter.custom" :value="OTHER_ENTRY">Other…</option>
                  </select>
                  <!-- A value that the list does not hold, such as the id of
                       a voice of the user's account at the provider, or a
                       text of the user (a <textarea> for a text of lines). -->
                  <template v-if="showsTextField(parameter)">
                    <textarea
                      v-if="parameter.text?.lines"
                      class="provider-settings-value provider-settings-text provider-settings-lines"
                      rows="3"
                      spellcheck="false"
                      autocapitalize="off"
                      autocomplete="off"
                      :maxlength="textMaxLength(parameter)"
                      :value="customText(parameter)"
                      :placeholder="textPlaceholder(parameter)"
                      @change="chooseText(parameter, $event)"
                    ></textarea>
                    <input
                      v-else
                      class="provider-settings-value provider-settings-text"
                      type="text"
                      spellcheck="false"
                      autocapitalize="off"
                      autocomplete="off"
                      :maxlength="textMaxLength(parameter)"
                      :value="customText(parameter)"
                      :placeholder="textPlaceholder(parameter)"
                      :title="customText(parameter)"
                      @change="chooseText(parameter, $event)"
                    >
                  </template>
                </template>
                <!-- An empty field stands for the provider's own default, as
                     the "Default" entry of a select does. -->
                <input
                  v-else
                  class="provider-settings-value"
                  type="number"
                  :step="parameter.step ?? 1"
                  :min="parameter.min"
                  :max="parameter.max"
                  :value="rangeText(parameter)"
                  :placeholder="parameter.default === undefined ? 'Default' : ''"
                  :title="rangeTitle(parameter)"
                  @change="chooseNumber(parameter, $event)"
                >
              </component>
              <ProviderSettingsSwitch
                v-else
                :data-parameter="parameter.name"
                :title="labelTitle(parameter)"
                :label="parameter.label"
                :on="switchIsOn(parameter)"
                @toggle="toggleSwitch(parameter)"
              />
            </template>
          </div>
        </template>
        <template v-if="inputHint">
          <div class="provider-settings-header">Input</div>
          <div class="provider-settings-hint">{{ inputHint }}</div>
        </template>
        <template v-if="lyricsHint">
          <div class="provider-settings-header">Lyrics</div>
          <div class="provider-settings-hint">{{ lyricsHint }}</div>
        </template>
      </div>
      <!-- Under the body, so that it is always in view. -->
      <button
        v-if="hasValues"
        class="provider-settings-reset"
        type="button"
        @click="resetToDefaults"
      >
        Reset to defaults
      </button>
    </template>
    <!-- A known provider has settings, but none for this model (a media
         model with no parameters, a chat model that takes no toggle). -->
    <div v-else class="provider-settings-empty">
      {{ !activeModel ? 'No provider selected' : descriptor ? 'No Settings for this model' : `No Settings for ${providerName}` }}
    </div>
    <PickerHandles @press="startResize" />
  </div>
</template>

<style scoped>
/* The width is that of the longest row with its whole label: each part
   that wraps or stretches (a hint, a note, a text field) takes no width
   of its own (`width: 0; min-width: 100%`). `min-width`, `max-width`, and
   `max-height` are set inline (`panelStyle`). No `overflow`: the handles
   are outside the border (`PickerHandles.vue`); the body scrolls. */
.provider-settings-popup {
  position: absolute;
  bottom: 100%;
  left: 0;
  width: max-content;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  margin-bottom: 4px;
  z-index: 50;
}

/* The radius keeps a scroll bar in the round corners of the panel. A
   stable gutter keeps a scroll bar that takes room (macOS with a mouse)
   off the labels. */
.provider-settings-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  border-radius: 7px;
}

.provider-settings-header {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--color-text);
  opacity: 0.5;
  padding: 8px 12px 4px;
}

.provider-settings-rows {
  padding: 4px;
}

/* Also the label of a switch row (ProviderSettingsSwitch.vue): a scoped
   rule of this file reaches the root of a child component, but not the
   elements in it. */
.provider-settings-rows :deep(.provider-settings-label) {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A row of the "Model Parameters" section: the label, then a select or a
   number field, and the text field of a value that the list does not hold
   on a line of its own. A grid, not a wrapping flex row: a flex row would
   count the text field and a second gap in the width of the panel, so the
   panel would get wider when the user picks "Other…". A switch parameter
   has the row of a provider toggle (ProviderSettingsSwitch.vue). */
.provider-settings-parameter {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  font-size: 13px;
}

.provider-settings-value {
  width: 110px;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background-color: var(--color-bg);
  color: var(--color-text);
  color-scheme: dark light;
  font-size: 13px;
  font-family: inherit;
  outline: none;
}

.provider-settings-value:focus {
  border-color: var(--color-text);
}

/* A voice id is longer than the field of a list, so it gets a line of its
   own, as wide as the row. */
.provider-settings-text {
  grid-column: 1 / -1;
  width: 0;
  min-width: 100%;
}

/* A text of lines (a script, a negative prompt): the user can make it
   taller. */
.provider-settings-lines {
  resize: vertical;
  min-height: 3em;
  line-height: 1.4;
}

/* The mark of a parameter that a request needs (`required`); the title
   of the label tells it. */
.provider-settings-label--required::after {
  content: " *";
  opacity: 0.7;
}

/* The same arrow as the sort select of the history panel. */
.provider-settings-select {
  padding-right: 24px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  text-overflow: ellipsis;
  -webkit-appearance: none;
  appearance: none;
}

.provider-settings-select option {
  background: var(--color-bg);
  color: var(--color-text);
}

.provider-settings-reset {
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-top: 1px solid var(--color-border);
  border-radius: 0 0 8px 8px;
  background: transparent;
  color: var(--color-text);
  font-size: 12px;
  font-family: inherit;
  text-align: center;
  opacity: 0.6;
  cursor: pointer;
  transition: opacity 0.1s;
}

.provider-settings-reset:hover {
  opacity: 1;
}

.provider-settings-hint {
  width: 0;
  min-width: 100%;
  padding: 4px 12px 10px;
  font-size: 12px;
  line-height: 1.4;
  opacity: 0.7;
}

.provider-settings-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 0;
  min-width: 100%;
  text-align: center;
  min-height: 72px;
  padding: 16px;
  font-size: 13px;
  opacity: 0.5;
}
</style>
