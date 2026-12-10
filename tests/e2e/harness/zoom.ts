import type { E2EBrowser } from './session'

// The zoom of an image or a font (`src/view/editor/imageZoom.ts`): one
// layer, `.dez-image-zoom`, over the conversation view or over the Help
// panel. Its content is the zoomed image, or the paper of a font's
// specimen. The content stays hidden until its picture is decoded and it
// is placed.

/** The state of the zoom: `opening` until its content shows and its
 *  animations are over. */
export type ZoomPhase = 'none' | 'opening' | 'open' | 'closing'

/** The state of the zoom that the page shows now. */
export async function zoomPhase (browser: E2EBrowser): Promise<ZoomPhase> {
  return browser.execute(() => {
    const layer = document.querySelector('.dez-image-zoom')
    if (!layer) return 'none'
    if (layer.hasAttribute('data-closing')) return 'closing'
    const content = layer.querySelector<HTMLElement>(':scope > :is(.dez-image-zoom__img, .dez-image-zoom__paper)')
    const shown = content !== null && content.style.visibility !== 'hidden' && layer.getAnimations({ subtree: true }).length === 0
    return shown ? 'open' : 'opening'
  })
}

/** Where the keyboard is: the zoom's layer (`layer`), its X (`close`), the
 *  editor (`editor`), the Help panel (`help`), or the tag name of another
 *  element. */
export async function zoomFocus (browser: E2EBrowser): Promise<string> {
  return browser.execute(() => {
    const focused = document.activeElement
    if (!focused) return 'none'
    if (focused.classList.contains('dez-image-zoom')) return 'layer'
    if (focused.classList.contains('dez-image-zoom__close')) return 'close'
    if (focused.matches('.cm-content')) return 'editor'
    if (focused.classList.contains('help-modal')) return 'help'
    return focused.tagName.toLowerCase()
  })
}
