import { renderScene } from 'dez-media/scene'
import * as scenes from './v1.js'

// The script app of the frame tests (explainer-frames.e2e.ts): it renders
// the scene that the call names at the size and the frame rate of the
// clips of the reference (1280 × 720 at 30 fps, `-qm`).
export default function main (parameters: { scene: keyof typeof scenes }, dez: Parameters<typeof renderScene>[1]) {
  return renderScene(scenes[parameters.scene], dez, { quality: '-qm' })
}
