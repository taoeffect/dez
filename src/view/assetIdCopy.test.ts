import sbp from '@sbp/sbp'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { copyAssetId } from './assetIdCopy'
import type { ToastData } from './toast/selectors'

// What the copy did, in order: a clipboard write, a close of a toast
// group, or a toast.
type Event =
  | { copy: string }
  | { close: string }
  | { toast: ToastData }

let events: Event[] = []
let writeClipboard: (text: string) => Promise<void>
let consoleError: MockInstance<typeof console.error>

sbp('sbp/selectors/register', {
  async 'dez.ui/copyText' (text: string): Promise<void> {
    events.push({ copy: text })
    await writeClipboard(text)
  },
  'dez.ui/closeToasts' (area: string, group: string): void {
    expect(area).toBe('app-global')
    events.push({ close: group })
  },
  'dez.ui/toast' (area: string, toast: ToastData): void {
    expect(area).toBe('app-global')
    events.push({ toast })
  },
})

beforeEach(() => {
  events = []
  writeClipboard = async () => {}
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('copyAssetId', () => {
  it('writes the mention to the clipboard in the click, before its first wait', () => {
    void copyAssetId('a')
    expect(events).toStrictEqual([{ copy: '@a' }])
  })

  it('closes the toast of the last copy, then tells the copy for 3 seconds at the bottom left', async () => {
    await copyAssetId('a')
    await copyAssetId('b')

    const copied = (mention: string): Event => ({
      toast: { message: `Copied ${mention} to clipboard.`, variant: 'success', duration: 3000, position: 'bottom-left', group: 'asset-id-copy' },
    })
    expect(events).toStrictEqual([
      { copy: '@a' }, { close: 'asset-id-copy' }, copied('@a'),
      { copy: '@b' }, { close: 'asset-id-copy' }, copied('@b'),
    ])
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('tells a clipboard that refuses in an error toast, with no "Copied" toast', async () => {
    writeClipboard = async () => { throw new Error('Write permission denied.') }
    await copyAssetId('a')

    expect(events).toStrictEqual([
      { copy: '@a' },
      { close: 'asset-id-copy' },
      {
        toast: {
          message: 'Dez could not copy @a to the clipboard. Try again.\n\nDetails: Write permission denied.',
          variant: 'error',
          position: 'bottom-left',
          group: 'asset-id-copy',
        },
      },
    ])
    expect(consoleError).toHaveBeenCalledOnce()
  })
})
