// The size of the jobs popup of the bottom bar (`jobsPanelSize` in
// app_state.json), in whole px. The user sets it with a drag of the open
// popup's top edge, left edge, or top left corner
// (`view/model-selector/pickerResize.ts`, anchor `right`): the popup opens
// up and to the left from the jobs tag, so its right edge stays where it
// is.
//
// `maxHeight` is a limit, as the model picker's (`modelPickerSize.ts`): the
// popup is as tall as its list of jobs, up to this limit and the room of the
// window, and the list scrolls.
export interface JobsPanelSize {
  width: number
  maxHeight: number
}

// The size of the popup before the user gives it one: wide enough for the
// asset chips and the call label of a row.
export const JOBS_PANEL_SIZE_DEFAULT: Readonly<JobsPanelSize> = { width: 440, maxHeight: 480 }

// The smallest size that a drag gives: the old fixed width, and the header,
// two rows, and the footer (the line of the jobs of an earlier start, and
// Cancel All).
export const JOBS_PANEL_SIZE_MIN: Readonly<JobsPanelSize> = { width: 320, maxHeight: 260 }

export function clampJobsPanelSize(size: JobsPanelSize): JobsPanelSize {
  return {
    width: Math.max(JOBS_PANEL_SIZE_MIN.width, Math.round(size.width)),
    maxHeight: Math.max(JOBS_PANEL_SIZE_MIN.maxHeight, Math.round(size.maxHeight)),
  }
}
