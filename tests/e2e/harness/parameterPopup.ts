import { Key } from 'webdriverio'
import { click, waitFor, waitForValue } from './dom'
import type { E2EBrowser } from './session'

// The provider settings popup of the bottom bar (the gear), as the specs of
// the media models read it: the "Model Parameters" of the active model.

/** One row of the "Model Parameters" section, with what its control
 *  shows. `text` is the text field of a value that the list does not hold:
 *  next to a list only while the list shows "Other…". `required`: the
 *  label has the mark of a row that needs a value (a list or a number row;
 *  a switch always has one). */
export type ParameterRow =
  | { name: string, label: string, required?: true, options: string[], picked: string, text?: string }
  | { name: string, label: string, required?: true, text: string }
  | { name: string, label: string, required?: true, number: string, min: string, max: string, step: string }
  | { name: string, label: string, on: boolean }

export interface PopupView {
  headers: string[]
  rows: ParameterRow[]
  /** The text of the first hint section ("Input", "Lyrics"). */
  hint: string | null
  /** Whether the popup has the "Reset to defaults" button. */
  reset: boolean
}

export async function popupOpen (browser: E2EBrowser): Promise<boolean> {
  return browser.execute(() => document.querySelector('.provider-settings-popup') !== null)
}

export async function openPopup (browser: E2EBrowser): Promise<void> {
  await click(browser, '.model-selector-gear')
  await waitFor(browser, '.provider-settings-popup')
}

export async function closePopup (browser: E2EBrowser): Promise<void> {
  await browser.keys([Key.Escape])
  await waitForValue(browser, 'popup open', () => popupOpen(browser), false)
}

/** What the open popup shows. */
export async function popupView (browser: E2EBrowser): Promise<PopupView> {
  return browser.execute(() => {
    const text = (el: Element | null): string => el?.textContent?.trim() ?? ''
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.provider-settings-popup [data-parameter]'), (row): ParameterRow => {
      const label = row.querySelector('.provider-settings-label')
      const base = { name: row.dataset.parameter ?? '', label: text(label), ...(label?.classList.contains('provider-settings-label--required') && { required: true as const }) }
      const select = row.querySelector('select')
      const textField = row.querySelector<HTMLInputElement>('input[type="text"]')
      if (select) {
        return {
          ...base,
          options: Array.from(select.options, (option) => option.text),
          picked: select.selectedOptions[0]?.text ?? '',
          ...(textField && { text: textField.value }),
        }
      }
      if (textField) return { ...base, text: textField.value }
      const input = row.querySelector('input')
      if (input) return { ...base, number: input.value, min: input.min, max: input.max, step: input.step }
      return { ...base, on: row.getAttribute('aria-checked') === 'true' }
    })
    const hint = document.querySelector('.provider-settings-hint')
    return {
      headers: Array.from(document.querySelectorAll('.provider-settings-header'), (header) => text(header)),
      rows,
      hint: hint ? text(hint) : null,
      reset: document.querySelector('.provider-settings-reset') !== null,
    }
  })
}

/** Gives the field of the parameter `name` the value `wanted` (for a list,
 *  the option with that text), then the `change` event that a user's edit
 *  ends with. wry's automation session takes no native keys for a field,
 *  so the page sets the value. */
export async function changeParameterField (browser: E2EBrowser, name: string, wanted: string, kind: 'option' | 'number' | 'text'): Promise<void> {
  await browser.execute((parameter: string, value: string, fieldKind: 'option' | 'number' | 'text') => {
    const control = { option: 'select', number: 'input[type="number"]', text: 'input[type="text"]' }[fieldKind]
    const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(`.provider-settings-popup [data-parameter="${parameter}"] ${control}`)
    if (!field) throw new Error(`changeParameterField: no ${fieldKind} field for ${parameter}`)
    if (fieldKind === 'option') {
      const option = Array.from((field as HTMLSelectElement).options).find((entry) => entry.text === value)
      if (!option) throw new Error(`changeParameterField: ${parameter} has no option ${value}`)
      option.selected = true
    } else {
      field.value = value
    }
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }, name, wanted, kind)
}
