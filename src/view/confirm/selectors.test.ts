import sbp from '@sbp/sbp'
import { afterEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { answerConfirm, answerDefault, confirmMessage, confirmRequest } from './request'
import './selectors'
import type { ConfirmOptions } from './selectors'

function confirm(options: ConfirmOptions): Promise<boolean | null> {
  return sbp('dez.ui/confirm', options) as Promise<boolean | null>
}

afterEach(() => {
  answerConfirm(false)
})

describe('dez.ui/confirm', () => {
  it('shows the message with Yes and No, and resolves with the answer', async () => {
    const yes = confirm({ message: 'Are you sure you want to delete this image?' })
    expect(confirmRequest.value).toMatchObject({
      message: 'Are you sure you want to delete this image?',
      confirmLabel: 'Yes',
      cancelLabel: 'No',
    })
    answerConfirm(true)
    expect(confirmRequest.value).toBeNull()
    await expect(yes).resolves.toBe(true)

    const no = confirm({ message: 'Close?', confirmLabel: 'Close', cancelLabel: 'Keep' })
    expect(confirmRequest.value).toMatchObject({ confirmLabel: 'Close', cancelLabel: 'Keep' })
    answerConfirm(false)
    expect(confirmRequest.value).toBeNull()
    await expect(no).resolves.toBe(false)
  })

  // A null label is no cancel button: it must not fall back to "No".
  it('shows a notice with only its OK button', async () => {
    const read = confirm({ message: 'Incognito stays on.', confirmLabel: 'OK', cancelLabel: null })
    expect(confirmRequest.value).toMatchObject({ confirmLabel: 'OK', cancelLabel: null })
    answerConfirm(true)
    await expect(read).resolves.toBe(true)
  })

  // The user picked no button of the first prompt: a caller that remembers
  // a no must not take it for one.
  it('closes an open prompt with no answer when a new prompt takes its place', async () => {
    const first = confirm({ message: 'First?' })
    const second = confirm({ message: 'Second?' })
    await expect(first).resolves.toBeNull()
    expect(confirmRequest.value?.message).toBe('Second?')

    answerConfirm(true)
    await expect(second).resolves.toBe(true)
  })

  it('takes only the first answer to a prompt', async () => {
    const answer = confirm({ message: 'Delete?' })
    answerConfirm(false)
    answerConfirm(true)
    await expect(answer).resolves.toBe(false)
  })

  // A prompt can open while the user types: the key that the user presses
  // next goes to the default button, so a caller can make it the safe one.
  it('answers with the default button: confirm, or cancel when the caller chose it', async () => {
    const yes = confirm({ message: 'Delete?' })
    expect(confirmRequest.value?.defaultButton).toBe('confirm')
    answerDefault()
    await expect(yes).resolves.toBe(true)

    const keep = confirm({ message: 'Cancel the job?', defaultButton: 'cancel' })
    expect(confirmRequest.value?.defaultButton).toBe('cancel')
    answerDefault()
    await expect(keep).resolves.toBe(false)
  })

  // The prompt sets the state of the box, and draws the message again
  // from it; the caller reads the state after the answer.
  it('shows a checkbox with a message that follows it', async () => {
    const checked = ref(true)
    const answer = confirm({ message: () => (checked.value ? 'Delete 1 file?' : 'Delete 3 files?'), checkbox: { label: 'Count it', checked } })
    const request = confirmRequest.value
    expect(request?.checkbox).toStrictEqual({ label: 'Count it', checked })
    expect(request && confirmMessage(request)).toBe('Delete 1 file?')

    checked.value = false
    expect(request && confirmMessage(request)).toBe('Delete 3 files?')
    answerConfirm(true)
    await expect(answer).resolves.toBe(true)

    confirm({ message: 'Close?' })
    expect(confirmRequest.value?.checkbox).toBeNull()
    expect(confirmRequest.value && confirmMessage(confirmRequest.value)).toBe('Close?')
  })
})
