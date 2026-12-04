// @ts-check
// dez-media/scene: renders a scene of Wanim (/libs/wanim/) into a frame
// sequence of `FrameWriter` (frames.js), which Dez encodes into one clip
// after the run. It joins what each run would else write again: the font
// chain of Wanim from `dez.fonts`, the load of MathJax, a canvas of
// skia-canvas, and a hook that takes each frame of the scene.
//
// Wanim draws on a canvas of skia-canvas and imports modules of Node, so
// only a Deno run with skia-canvas loads this entry: mod.js does not import
// it, and the import map of a page does not have it (`DENO_ONLY_IMPORTS`,
// src/model/tools/appTemplates.ts).

import { Canvas } from 'skia-canvas'
import { configure_fonts, preload_submodules, QUALITY_FLAGS, render_scene_to_canvas, Scene } from 'wanim'
import { FrameWriter } from './frames.js'

/** @typedef {import('./canvas.js').ShippedFont} ShippedFont */

/**
 * A face of Wanim's font chain: a font file, with its family and its
 * weight (those of the file by default). A face with `fallback: false`
 * draws only text that names its family (the `font` option of a `Text`).
 * @typedef {{ path: string, family?: string, weight?: number, fallback?: boolean }} FontFace
 */

/**
 * The options of `renderScene`.
 * - `name`: the name of the clip (`<name>.frames` in the output folder);
 *   the name of the class of the scene by default, with `_` in place of
 *   each run of characters that a name of a clip cannot have.
 * - `quality`: the size and the frame rate of the clip, as the flags of
 *   Manim: `'-ql'` (854 × 480 at 15 fps), `'-qm'` (1280 × 720 at 30 fps,
 *   the default), `'-qh'` (1920 × 1080 at 60 fps), or `'-q4k'`
 *   (3840 × 2160 at 60 fps).
 * - `alpha`: a clear background. The clip keeps the alpha of each pixel
 *   (MOV with the PNG codec), for an overlay with `video ffmpeg`.
 * - `fonts`: font files that Wanim tries before the shipped fonts, as a
 *   font file of the work folder: each the path of a file, or a face
 *   `{ path, family, weight, fallback }`.
 * @typedef {{ name?: string, quality?: string, alpha?: boolean, fonts?: readonly (string | FontFace)[] }} SceneOptions
 */

/**
 * The facts of the clip that `renderScene` wrote.
 * @typedef {{ frames: number, fps: number, width: number, height: number }} RenderedScene
 */

/**
 * Renders the scene `SceneClass` (a class that extends `Scene` of Wanim)
 * into the frame sequence `<name>.frames` of `dez.outputFolder`, one frame
 * for each frame of the scene: a `play` of 1 s at 30 fps gives 30 frames,
 * and a `wait` gives the frames of its time too.
 *
 * Text draws with the faces of `options.fonts`, then with the shipped fonts
 * (`dez.fonts`). A run of text takes the family that it names (the `font`
 * option of a `Text`, or `<span font_family="…">`) first, then each family
 * of the chain in its order, and in a family the face with the nearest
 * weight (`{ weight: W.BOLD }`, `<b>`): the first face that has a character
 * draws it. The poster fonts (Anton, Bebas Neue) draw only text that names
 * them.
 *
 * @param {new (...args: any[]) => Scene} SceneClass
 * @param {{ outputFolder: string, fonts: readonly ShippedFont[] }} dez the `dez` object of the run
 * @param {SceneOptions} [options]
 * @returns {Promise<RenderedScene>}
 */
export async function renderScene(SceneClass, dez, options = {}) {
  if (typeof SceneClass !== 'function' || !(SceneClass.prototype instanceof Scene)) {
    throw new TypeError('renderScene takes the class of a scene first: a class that extends `Scene` of wanim, as `class Intro extends Scene { construct() { … } }`, and not an object of it.')
  }
  if (typeof dez?.outputFolder !== 'string' || !Array.isArray(dez.fonts)) {
    throw new TypeError('renderScene takes the `dez` object of the run second: it writes the frames into `dez.outputFolder`, and draws text with `dez.fonts`.')
  }
  // A class name can hold `$` and letters that are not ASCII, which
  // `FrameWriter` refuses in the name of a clip.
  const { name = SceneClass.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'scene', quality = '-qm', alpha = false, fonts = [] } = options ?? {}
  if (typeof quality !== 'string' || !Object.hasOwn(QUALITY_FLAGS, quality)) {
    const flags = Object.entries(QUALITY_FLAGS).map(([flag, [, width, height, fps]]) => `"${flag}" (${width} × ${height} at ${fps} fps)`)
    throw new RangeError(`renderScene takes \`quality\` as ${flags.join(', ')}: ${JSON.stringify(quality)} is not one.`)
  }
  if (!Array.isArray(fonts) || !fonts.every(isFontEntry)) {
    throw new TypeError('renderScene takes `fonts` as a list of font files, which Wanim tries before the shipped fonts: each the path of a file, as `${dez.workFolder}/data-1.ttf`, or a face, as { path: `${dez.workFolder}/data-1.ttf`, family: "My Font", weight: 700, fallback: false }. The family and the weight are those of the file by default; with `fallback: false` the face draws only text that names its family.')
  }

  configure_fonts([...fonts, ...shippedFaces(dez.fonts)])
  await preload_submodules(['mathjax'])
  const canvas = new Canvas(16, 16, { gpu: false })
  /** @type {SceneFrames | undefined} */
  let sceneFrames
  await render_scene_to_canvas(SceneClass, /** @type {any} */ (canvas), {
    quality,
    // A realtime run waits for the time of each frame, and the run has no
    // GPU.
    realtime: false,
    useWebGL: false,
    // Wanim calls this after it sized the canvas and made the camera of the
    // scene, and before the first line of `construct`: so a wrong name or
    // alpha fails before the scene does its work.
    onSceneReady(scene) {
      const { renderer } = /** @type {Scene} */ (scene)
      const fps = renderer.camera.frame_rate
      sceneFrames = new SceneFrames(renderer, canvas, new FrameWriter(dez.outputFolder, name, { fps, width: canvas.width, height: canvas.height, alpha }), alpha)
    },
  })
  if (sceneFrames === undefined) throw new Error('Wanim did not start the scene.')
  if (sceneFrames.count === 0) {
    throw new Error('The scene gave no frame: Wanim skipped each of its animations (`skip_animations`). Let the scene play at least one animation or wait.')
  }
  return { frames: sceneFrames.writer.end(), fps: sceneFrames.fps, width: canvas.width, height: canvas.height }
}

/** @param {unknown} entry */
function isFontEntry(entry) {
  if (typeof entry === 'string') return true
  if (typeof entry !== 'object' || entry === null) return false
  const { path, family, weight, fallback } = /** @type {Partial<Record<keyof FontFace, unknown>>} */ (entry)
  return typeof path === 'string' &&
    (family === undefined || typeof family === 'string') &&
    (weight === undefined || Number.isFinite(weight)) &&
    (fallback === undefined || typeof fallback === 'boolean')
}

// The faces of Wanim's font chain: each font of `dez.fonts`, in their order,
// with the family and the weight of the manifest. A poster font is no
// fallback: it draws only text that names its family.
/** @param {readonly ShippedFont[]} fonts */
function shippedFaces(fonts) {
  return fonts.map(({ path, family, weight, display }) => ({ path, family, weight, fallback: !display }))
}

// Takes each frame of a scene into a `FrameWriter`. Wanim draws a frame on
// the canvas, then calls `add_frame` of its renderer with the count of the
// frames that the drawing stands for: a wait gives one call for all of its
// frames. A call while `skip_animations` (a scene that runs ahead to a
// section) gives no frame of the clip.
class SceneFrames {
  count = 0

  /**
   * @param {any} renderer the `CanvasSceneRenderer` of the scene
   * @param {Canvas} canvas
   * @param {FrameWriter} writer
   * @param {boolean} alpha
   */
  constructor(renderer, canvas, writer, alpha) {
    /** @type {number} */
    this.fps = renderer.camera.frame_rate
    this.writer = writer
    const addFrame = renderer.add_frame.bind(renderer)
    renderer.add_frame = (/** @type {unknown} */ frame, count = 1) => {
      const skipped = renderer.skip_animations
      addFrame(frame, count)
      if (skipped) return
      // One PNG for all of the frames of one call.
      const png = canvas.toBufferSync('png')
      const still = { toBufferSync: () => png }
      for (let index = 0; index < count; index += 1) writer.add(still)
      this.count += count
    }
    if (alpha) {
      renderer.camera.background_opacity = 0
      // Wanim clears the canvas of each frame with a fill of the background
      // color, and a fill of a clear color changes no pixel: each frame
      // would keep what the frames before it drew.
      const ctx = canvas.getContext('2d')
      const updateFrame = renderer.update_frame.bind(renderer)
      renderer.update_frame = (/** @type {unknown[]} */ ...args) => {
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.restore()
        return updateFrame(...args)
      }
    }
  }
}
