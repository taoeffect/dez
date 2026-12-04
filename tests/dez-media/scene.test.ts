import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Scene } from 'wanim'
import { renderScene } from '../../src-tauri/libs/dez-media/scene.js'

// skia-canvas loads a native file, which only a Deno run of Dez has, and
// Wanim draws with it (the e2e specs render real scenes). Here each scene
// starts, then draws one frame of 16 × 16 pixels.
vi.mock('skia-canvas', () => ({
  Canvas: class {
    width = 16
    height = 16
    toBufferSync() {
      return new Uint8Array(1)
    }
  },
}))
vi.mock('wanim', () => ({
  Scene: class {},
  QUALITY_FLAGS: { '-qm': ['720p30', 1280, 720, 30] },
  configure_fonts() {},
  async preload_submodules() {},
  async render_scene_to_canvas(_SceneClass: unknown, _canvas: unknown, { onSceneReady }: { onSceneReady: (scene: unknown) => void }) {
    const renderer = { camera: { frame_rate: 30 }, skip_animations: false, add_frame(_frame: unknown, _count?: number) {} }
    onSceneReady({ renderer })
    renderer.add_frame(null, 1)
  },
}))

let output = ''

beforeEach(() => {
  output = mkdtempSync(join(tmpdir(), 'dez-scene-'))
})

afterEach(() => {
  rmSync(output, { recursive: true, force: true })
})

describe('dez-media renderScene', () => {
  // A class name can hold `$` and letters that are not ASCII, and a class
  // can have no name, but `FrameWriter` takes only ASCII letters, digits,
  // "-", "_", and "." in the name of a clip.
  it('names the clip after the class of the scene, with "_" for each run of characters that a clip name cannot have', async () => {
    class $Intro extends Scene {}
    class Größe extends Scene {}
    for (const SceneClass of [$Intro, Größe, class extends Scene {}]) {
      await renderScene(SceneClass, { outputFolder: output, fonts: [] })
    }

    expect(readdirSync(output).sort()).toStrictEqual(['Gr_e.frames', '_Intro.frames', 'scene.frames'])
  })
})
