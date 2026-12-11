<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import sbp from '@sbp/sbp'
import { JOBS_PANEL_SIZE_MIN } from '../../model/jobsPanelSize'
import { ASSET_ICON_SHAPES } from '../assetIcons'
import { useTabPopup } from '../composables/useTabPopup'
import { isInPreviewBox, type OutsideChip } from '../editor/assetPreview'
import PickerHandles from '../model-selector/PickerHandles.vue'
import { usePickerResize } from '../model-selector/pickerResize'
import { useModelState } from '../modelState'
import { showJobDetails } from './jobDetailsDialog'
import { CANCEL_ALL_JOBS_QUESTION, earlierJobsText, jobDetailsTexts, jobRowTexts, jobsTagTexts, popupJobOrder, type JobChipTexts, type JobsWheelSegment } from './jobsLabel'

// `barRoom`: how many pixels the right end of the bottom bar can still
// grow (AppLayout.vue); below 0 when the bar is too narrow already.
const props = withDefaults(defineProps<{ barRoom?: number }>(), { barRoom: Infinity })

const { activeTabId, activeTabJobs, modelDisplayNames, settings } = useModelState()

// The jobs of the batch of the tag (`JobRows`): the open ones, and the
// ended ones, until the reply ends. The array of the store, in the order of
// the job numbers: the popup sorts a copy (`popupJobOrder`).
const jobRows = computed(() => activeTabJobs.value.rows)
const earlierJobs = computed(() => activeTabJobs.value.earlier)
const earlierText = computed(() => earlierJobsText(earlierJobs.value))
const hasJobs = computed(() => jobRows.value.length > 0 || earlierText.value !== null)
const tag = computed(() => jobsTagTexts(jobRows.value, earlierJobs.value))

// The progress wheel, in the 10 × 10 box of its SVG. While a job runs, it
// is a ring: with a stroke of 2.5, it fills the box, and its hole is 5
// wide. With no job that runs, it is a pie: a stroke of 5 reaches from the
// center to the edge. Each part of the ended jobs is one dash of the
// stroke, as long as its share, after the parts before it
// (`JobsWheelSegment`). The length of each circle is 1 (`pathLength`), so
// a dash keeps its angle when the ring changes to the pie.
const RING = { radius: 3.75, width: 2.5 }
const PIE = { radius: 2.5, width: 5 }
const wheel = computed(() => tag.value.running ? RING : PIE)

function segmentStyle({ start, fraction }: JobsWheelSegment): Record<string, string> {
  return { strokeDasharray: `${fraction} 1`, strokeDashoffset: `${-start}` }
}

// The short form of the tag: each count after a dot of the color of its
// part, with no words; the label of the button and its tooltip tell them.
// The tag takes it only when its full form would push the right end of
// the bottom bar out of the window (a narrow window, a long model name):
// the full form needs more room than the shown form by the width of its
// text minus the width of the shown text. A hidden copy of the full text
// gives that width (`.jobs-tag__full-text`).
const short = ref(false)
const textEl = ref<HTMLElement | null>(null)
const fullTextEl = ref<HTMLElement | null>(null)

function fitTag(): void {
  if (!textEl.value || !fullTextEl.value) return
  const growth = fullTextEl.value.getBoundingClientRect().width - textEl.value.getBoundingClientRect().width
  // Half a pixel for the rounding of the widths.
  short.value = props.barRoom < growth - 0.5
}

// After the DOM update, so the widths are those of the new text. A new
// form changes the width of the end of the bar, and so its room: then
// the same choice comes again.
watch([() => props.barRoom, () => tag.value.text, textEl], fitTag, { flush: 'post' })

// The popup of the jobs. It cancels the jobs of the tab that was active
// when it opened (`popupTabId`, null while it is closed), and closes when
// the active tab changes, or when the tab has no job left to show.
const areaEl = ref<HTMLElement | null>(null)
const popupEl = ref<HTMLElement | null>(null)
const popupTabId = ref<string | null>(null)

// The user's size of the popup (`pickerResize.ts`). It opens up and to the
// left from the tag, so its right edge stays where it is.
const { shownSize, startResize } = usePickerResize(popupEl, {
  storedSize: () => settings.value.jobsPanelSize,
  min: JOBS_PANEL_SIZE_MIN,
  anchor: 'right',
  save: (size) => sbp('dez.model/settings/setBoxSize', 'jobsPanel', size),
})
const popupStyle = computed(() => ({ width: `${shownSize.value.width}px`, maxHeight: `${shownSize.value.maxHeight}px` }))

// The time of the rows. A 1 s timer moves it while the popup is open, so
// the times of the jobs that run count on; nothing ticks while it is
// closed.
const now = ref(0)
let ticker: ReturnType<typeof setInterval> | undefined

// The rows in the order of the popup (`popupJobOrder`): the ended jobs by
// outcome as the parts of the tag, then the running jobs, each group by
// start. A job that ends moves to the group of its outcome. The order
// reads no `now`, so a tick of the clock does not sort the rows again.
const orderedRows = computed(() => popupJobOrder(jobRows.value))
const rows = computed(() => orderedRows.value.map((row) => jobRowTexts(row, now.value, modelDisplayNames.value)))
const anyOpen = computed(() => rows.value.some((row) => row.cancel !== null))
const detailsColumn = computed(() => rows.value.some((row) => row.details !== null))

function openPopup(): void {
  popupTabId.value = activeTabId.value
  now.value = Date.now()
  ticker = setInterval(() => { now.value = Date.now() }, 1000)
}

// The preview box of a chip closes with the popup.
function closePopup(): void {
  popupTabId.value = null
  clearInterval(ticker)
  ticker = undefined
  sbp('dez.editor/previewOutsideChip', null)
}

function togglePopup(): void {
  if (popupTabId.value) closePopup()
  else openPopup()
}

// One job asks nothing: its row tells what a cancel does.
function cancelJob(id: string): void {
  if (popupTabId.value) sbp('dez.stream/cancelJobs', popupTabId.value, [id])
}

// The popup stays open under the question, a layer over the whole window
// (`useTabPopup`), so that "Keep Jobs" leaves the list in view.
async function cancelAll(): Promise<void> {
  const tabId = popupTabId.value
  if (!tabId) return
  const confirmed = await sbp('dez.ui/confirm', { message: CANCEL_ALL_JOBS_QUESTION, confirmLabel: 'Cancel Jobs', cancelLabel: 'Keep Jobs' }) as boolean | null
  if (confirmed) sbp('dez.stream/cancelJobs', tabId, 'all')
}

// The details dialog of a job, a layer over the whole window: the request
// of a `model_invoke` job, or the call text of a job that runs code or a
// program. The popup stays open under it. The focus goes back where it
// was: the editor after a click (the button keeps the focus where it is),
// or the button.
function showDetails(id: string): void {
  const row = jobRows.value.find((job) => job.id === id)
  const texts = row && jobDetailsTexts(row, modelDisplayNames.value)
  if (!texts) return
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  showJobDetails(texts, opener)
}

// A rest of the pointer on a chip shows its asset next to the popup, in
// the preview box of the editor (`dez.editor/previewOutsideChip`). Not
// during a drag: a resize of the popup can pass over a chip.
function previewChip(event: PointerEvent, chip: JobChipTexts): void {
  if (event.buttons !== 0 || !popupEl.value) return
  const outside: OutsideChip = { element: event.currentTarget as HTMLElement, anchor: popupEl.value, asset: chip.asset, label: chip.text }
  sbp('dez.editor/previewOutsideChip', outside)
}

// A press in the preview box of a chip is for its asset: a click on its
// player plays the clip, and the popup and the box stay.
useTabPopup({ area: areaEl, tabId: popupTabId, close: closePopup, keeps: isInPreviewBox })

watch(hasJobs, (has) => {
  if (!has && popupTabId.value) closePopup()
})

onUnmounted(closePopup)
</script>

<template>
  <!-- While the active tab has a job to show: a row of the batch (open,
       ended, cancelled, or stopped), or an ended job of an earlier start of
       Dez. The popup is next to the tag, out of any box that cuts its
       content. -->
  <div v-if="hasJobs" ref="areaEl" class="jobs-area">
    <!-- `mousedown.prevent` (here and on each button of the popup) keeps the
         focus and the caret where they are. -->
    <button
      type="button"
      class="jobs-tag"
      :class="{ 'jobs-tag--short': short }"
      :title="tag.tooltip"
      :aria-label="short ? tag.text : undefined"
      aria-haspopup="dialog"
      :aria-expanded="popupTabId !== null"
      @mousedown.prevent
      @click="togglePopup"
    >
      <!-- The progress wheel. The parts of the ended jobs (done, failed,
           cancelled) fill it clockwise from 12 o'clock: a ring over a faint
           track while a job runs, a pie when none runs. -->
      <svg class="jobs-tag__wheel" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle v-if="tag.running" class="jobs-tag__track" cx="5" cy="5" :r="RING.radius" :stroke-width="RING.width" />
        <circle
          v-for="segment in tag.segments"
          :key="segment.outcome"
          class="jobs-tag__segment"
          :data-outcome="segment.outcome"
          cx="5"
          cy="5"
          :r="wheel.radius"
          :stroke-width="wheel.width"
          pathLength="1"
          transform="rotate(-90 5 5)"
          :style="segmentStyle(segment)"
        />
      </svg>
      <!-- One box for every part, as the tag puts a gap between its
           children; the separators are text, so the text of the tag reads
           as `1 done · 1 failed`. -->
      <span ref="textEl" class="jobs-tag__text"><template v-for="(part, index) in tag.parts" :key="part.kind"><span v-if="index > 0 && !short" class="jobs-tag__separator"> · </span><span :class="`jobs-tag__count--${part.kind}`"><span v-if="short" class="jobs-tag__dot" aria-hidden="true" />{{ short ? part.count : part.text }}</span></template></span>
    </button>
    <span ref="fullTextEl" class="jobs-tag__full-text" aria-hidden="true">{{ tag.text }}</span>
    <div v-if="popupTabId" ref="popupEl" class="jobs-popup" :style="popupStyle" role="dialog" aria-label="Jobs">
      <div class="jobs-popup__header">Jobs</div>
      <ul class="jobs-popup__list">
        <!-- A row that a reply got (`data-read`), and a row of a job that
             a cancel or a stop ended (`data-outcome="cancelled"`), are
             quiet: they have no cancel, and only the chips keep the full
             color. -->
        <li
          v-for="row in rows"
          :key="row.id"
          class="jobs-popup__job"
          :data-job-id="row.id"
          :data-state="row.state"
          :data-outcome="row.outcome"
          :data-read="row.read ? '' : undefined"
        >
          <div class="jobs-popup__facts">
            <div class="jobs-popup__line">
              <span class="jobs-popup__title">{{ row.title }}</span>
              <span class="jobs-popup__id">{{ row.id }}</span>
              <span class="jobs-popup__time" :title="row.timeTooltip">{{ row.time }}</span>
            </div>
            <!-- The tool, the model, and how the call begins, on one line
                 that ends in "…" when it does not fit. -->
            <div class="jobs-popup__call">
              <span class="jobs-popup__tool">{{ row.tool }}</span><span v-if="row.model" class="jobs-popup__model" :title="row.model.tooltip"> · {{ row.model.name }}</span><span v-if="row.label" class="jobs-popup__label" :title="row.label">{{ row.label }}</span>
            </div>
            <!-- The assets that the job made, as the `@id` chips of the
                 editor. A rest of the pointer on one shows the asset next
                 to the popup. An asset that the reply does not hold yet has
                 the symbol of its kind and no id. -->
            <div v-if="row.assets.length > 0" class="jobs-popup__assets">
              <span
                v-for="(chip, index) in row.assets"
                :key="index"
                class="jobs-popup__asset"
                :data-asset-id="chip.asset.id ?? undefined"
                :title="chip.tooltip"
                @pointerenter="previewChip($event, chip)"
              >
                <svg v-if="chip.asset.id === null" class="jobs-popup__asset-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <component :is="shapeTag" v-for="([shapeTag, attributes], shape) in ASSET_ICON_SHAPES[chip.kind]" :key="shape" v-bind="attributes" />
                </svg>{{ chip.text }}
              </span>
            </div>
            <div
              class="jobs-popup__status"
              :class="{ 'jobs-popup__status--running': row.outcome === 'running', 'jobs-popup__status--error': row.outcome === 'failed', 'jobs-popup__status--cancelled': row.outcome === 'cancelled' }"
              :title="row.statusTooltip"
            >{{ row.status }}</div>
          </div>
          <!-- Fixed columns, so the times and the buttons of all rows line
               up: the cancel at the right end, and the details button left
               of it while a row of the popup has one. -->
          <div class="jobs-popup__actions" :class="{ 'jobs-popup__actions--details': detailsColumn }">
            <button
              v-if="row.details"
              type="button"
              class="jobs-popup__icon-button jobs-popup__details"
              :title="row.details.tooltip"
              :aria-label="row.details.label"
              @mousedown.prevent
              @click="showDetails(row.id)"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" aria-hidden="true">
                <circle cx="6" cy="6" r="5" />
                <path d="M6 5.4v3.1" />
                <circle cx="6" cy="3.6" r="0.4" fill="currentColor" />
              </svg>
            </button>
            <button
              v-if="row.cancel"
              type="button"
              class="jobs-popup__icon-button jobs-popup__cancel"
              :title="row.cancel.tooltip"
              :aria-label="row.cancel.label"
              @mousedown.prevent
              @click="cancelJob(row.id)"
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
                <path d="M2 2l6 6M8 2l-6 6" />
              </svg>
            </button>
          </div>
        </li>
      </ul>
      <!-- The line of the jobs of an earlier start of Dez, and Cancel All,
           share one strip. -->
      <div v-if="earlierText || anyOpen" class="jobs-popup__footer">
        <span v-if="earlierText" class="jobs-popup__earlier">{{ earlierText }}</span>
        <button v-if="anyOpen" type="button" class="jobs-popup__cancel-all" @mousedown.prevent @click="cancelAll">Cancel All</button>
      </div>
      <PickerHandles anchor="right" @press="startResize" />
    </div>
  </div>
</template>

<style scoped>
/* `--jobs-gray`: the gray of the cancelled jobs, the separators of the tag,
   and the call of a row. Its percentage keeps a contrast of 4.5:1 on the
   background in both themes (the muted color of the theme has less on the
   light background), so it is set in this one place. */
.jobs-area {
  --jobs-gray: color-mix(in srgb, var(--color-text) 60%, var(--color-bg));
  position: relative;
  display: flex;
  flex-shrink: 0;
}

/* A rounded tag, with the border and the font of Submit (SubmitButton.vue)
   next to it. */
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
  line-height: 1;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: border-color 0.15s;
}

/* The rules that set the width of the text of the tag, which its hidden
   full text must share: `fitTag` compares the two widths, and with another
   font the tag would take its short form at the wrong width. */
.jobs-tag,
.jobs-tag__full-text {
  font-family: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.jobs-tag:hover,
.jobs-tag[aria-expanded='true'] {
  border-color: var(--color-muted);
}

.jobs-tag__wheel {
  flex-shrink: 0;
}

/* Each part of the wheel has the color of its words in the text: done in
   the green of the Dez logo (`--color-brand`, App.vue), failed in red,
   cancelled in gray. The track is a faint green, so the ring shows with
   no job ended. The ends of the parts are square, so that the parts meet
   with no overlap. */
.jobs-tag__track,
.jobs-tag__segment {
  fill: none;
}

.jobs-tag__track {
  stroke: color-mix(in srgb, var(--color-brand) 25%, transparent);
}

/* The parts move and grow as the jobs end. The size of the circle changes
   too, from the ring to the pie, so its hole closes. */
.jobs-tag__segment {
  stroke-linecap: butt;
  transition: stroke-dasharray 0.3s, stroke-dashoffset 0.3s, r 0.3s, stroke-width 0.3s;
}

.jobs-tag__segment[data-outcome='done'] {
  stroke: var(--color-brand);
}

.jobs-tag__segment[data-outcome='failed'] {
  stroke: var(--color-error);
}

.jobs-tag__segment[data-outcome='cancelled'] {
  stroke: var(--color-muted);
}

/* The words of the failed jobs are red; those of the cancelled jobs, and
   the separators, are gray (`--jobs-gray`). The done and the running jobs
   keep the color of the text. */
.jobs-tag__count--failed {
  color: var(--color-error);
}

.jobs-tag__count--cancelled {
  color: var(--jobs-gray);
}

.jobs-tag__separator {
  color: var(--jobs-gray);
}

/* The short form (`short`): `● 2  ● 1  ○ 2`. Each dot has the color of the
   part of the wheel, and the running jobs have a ring, as their part of
   the wheel is still open. */
.jobs-tag--short .jobs-tag__text {
  display: inline-flex;
  gap: 7px;
}

.jobs-tag--short .jobs-tag__text > span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.jobs-tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.jobs-tag__count--done .jobs-tag__dot {
  background: var(--color-brand);
}

.jobs-tag__count--failed .jobs-tag__dot {
  background: var(--color-error);
}

.jobs-tag__count--cancelled .jobs-tag__dot {
  background: var(--color-muted);
}

.jobs-tag__count--running .jobs-tag__dot {
  box-shadow: inset 0 0 0 1.5px var(--color-brand);
}

/* The full text of the tag, hidden, for its width (`fitTag`). To the left
   from the right end of the tag, so that it never reaches past the end of
   the bar. */
.jobs-tag__full-text {
  position: absolute;
  top: 0;
  right: 0;
  visibility: hidden;
  pointer-events: none;
}

/* Over the right end of the bar, with the look of the money limit popup
   (UsageLabel.vue). Its size is the user's (`popupStyle`); the list holds
   the open jobs and the ended ones of the batch, so it scrolls. The popup
   does not clip, as the resize handles are outside its border
   (`PickerHandles`). */
.jobs-popup {
  position: absolute;
  bottom: 100%;
  right: 0;
  display: flex;
  flex-direction: column;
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
  /* As wide at the right as at the left: the buttons stay clear of the
     scrollbar of the list, which WebKitGTK draws over the content. */
  padding: 6px 12px;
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

/* The call is quiet by its color, not by an opacity of the label: the "…"
   of a cut call takes the color of the whole line. */
.jobs-popup__call {
  color: var(--jobs-gray);
}

.jobs-popup__tool,
.jobs-popup__model {
  color: var(--color-text);
}

.jobs-popup__label {
  margin-left: 8px;
}

.jobs-popup__status {
  opacity: 0.75;
}

.jobs-popup__status--running {
  color: var(--color-brand);
  opacity: 1;
}

/* The dots after "Running" count 0, 1, 2, 3, and start again, 500 ms
   each. They are generated content, so the text of the status stays
   `Running` (the e2e specs read it). `/ ''` hides them from screen readers
   where WebKit knows that form; an older WebKit drops that line and keeps
   the first. The dots keep their full width and a clip shows a part of
   them, so nothing after the word moves. CSS and no timer: a timer would
   draw every row again, as the 1 s ticker of the times does. Each dot is
   a third of the width: the 4 steps of `jump-none` clip 3, 2, 1, and 0
   thirds. */
.jobs-popup__status--running::after {
  content: '...';
  content: '...' / '';
  display: inline-block;
  animation: jobs-running-dots 2s steps(4, jump-none) infinite;
}

@keyframes jobs-running-dots {
  from {
    clip-path: inset(0 100% 0 0);
  }

  to {
    clip-path: inset(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .jobs-popup__status--running::after {
    animation: none;
    clip-path: none;
  }
}

.jobs-popup__status--error {
  color: var(--color-error);
  opacity: 1;
}

/* The gray of the cancelled jobs of the tag. */
.jobs-popup__status--cancelled {
  color: var(--jobs-gray);
  opacity: 1;
}

/* A row that a reply got, and a row of a job that a cancel or a stop
   ended, are quiet, at one opacity: the parts that are quiet in an open
   row too do not take a second one, so that the small text stays
   readable. The chips of a read row keep the full color, as the assets
   are what the user comes back for. The status of a cancelled row keeps
   its gray, which is quiet already. */
.jobs-popup__job[data-read] .jobs-popup__line,
.jobs-popup__job[data-read] .jobs-popup__call,
.jobs-popup__job[data-read] .jobs-popup__status,
.jobs-popup__job[data-outcome='cancelled'] .jobs-popup__line,
.jobs-popup__job[data-outcome='cancelled'] .jobs-popup__call {
  opacity: 0.6;
}

.jobs-popup__job[data-read] .jobs-popup__id,
.jobs-popup__job[data-read] .jobs-popup__time,
.jobs-popup__job[data-outcome='cancelled'] .jobs-popup__id,
.jobs-popup__job[data-outcome='cancelled'] .jobs-popup__time {
  opacity: 1;
}

.jobs-popup__job[data-read] .jobs-popup__call,
.jobs-popup__job[data-outcome='cancelled'] .jobs-popup__call {
  color: var(--color-text);
}

.jobs-popup__job[data-read] .jobs-popup__status--error {
  opacity: 0.9;
}

/* The `@id` chips of the editor (`.dez-mention` in `dezTheme`), in the
   colors of the theme, in a row that wraps. Only a chip with an id has the
   font of the ids: a chip of an asset with no id yet shows its kind. */
.jobs-popup__assets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  margin: 2px 0;
  font-size: 12px;
}

.jobs-popup__asset {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 4px;
  border-radius: 4px;
  background-color: var(--color-mention-bg);
  color: var(--color-mention);
  line-height: 18px;
  white-space: nowrap;
  cursor: default;
}

/* A hover shows the asset (`previewChip`): the ring of the editor's chips
   tells that the chip answers the pointer. */
.jobs-popup__asset:hover {
  box-shadow: inset 0 0 0 1px var(--color-mention-ring);
}

.jobs-popup__asset[data-asset-id] {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
}

.jobs-popup__asset-icon {
  flex-shrink: 0;
  width: 12px;
  height: 12px;
}

/* Fixed columns, so the times and the buttons of all rows line up. Moved
   up, so that the middle of a button is at the middle of the title line. */
.jobs-popup__actions {
  display: grid;
  grid-template-columns: 20px;
  column-gap: 2px;
  flex-shrink: 0;
  margin-top: -3px;
}

.jobs-popup__actions--details {
  grid-template-columns: 20px 20px;
}

.jobs-popup__details {
  grid-column: 1;
}

.jobs-popup__cancel {
  grid-column: -2;
}

/* Dim until a hover, as the other icon buttons of the bottom bar. */
.jobs-popup__icon-button {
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

.jobs-popup__icon-button:hover,
.jobs-popup__icon-button:focus-visible {
  opacity: 0.9;
  background: var(--color-tab-bar);
}

/* The focus ring of the keyboard, as on the buttons of the prompts. */
.jobs-popup__icon-button:focus-visible,
.jobs-popup__cancel-all:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.jobs-popup__earlier {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  opacity: 0.6;
}

.jobs-popup__footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid var(--color-border);
}

.jobs-popup__cancel-all {
  flex-shrink: 0;
  margin-left: auto;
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
