# wanim

Manim-style animations in JavaScript (npm `@wanimjs/wanim` 0.1.3, MIT): shapes, text, TeX formulas, graphs, and
their animations, drawn on a canvas. With skia-canvas and `FrameWriter` of `dez-media/frames`, a run makes the
frames of a clip. Wanim itself writes no video file.

## Where it works

In `js_eval`, and in a script app whose `manifest.json` has `"native": ["skia-canvas"]`: Wanim draws on a canvas of
skia-canvas, and it imports modules of Node (`node:fs`). A UI page cannot load it.

`js_eval` loads it with `const W = await import("wanim")`. A script app imports it by name:
`import * as W from "wanim"` (`@wanimjs/wanim` is the same module). It also loads `numpy-ts` (arrays) and
`opentype.js` (font files), which a run can import by name too.

The TypeScript types are in `/libs/wanim/dist/`: `index.d.ts`, and one `.d.ts` file next to each module. Read them
for the exact names and options (`apps read`, `apps grep`). The names follow Manim Community: `Circle`, `Square`,
`Text`, `MathTex`, `Axes`, `Create`, `Write`, `FadeIn`, `Transform`, `next_to`, `to_edge`, `UP`, `BLUE`.

## A scene to frames

```ts
import { Canvas } from "skia-canvas"
import { FrameWriter } from "dez-media/frames"
import * as W from "wanim"

export default async function main(parameters, dez) {
  // The run sees no font of the computer. A chain of the regular faces
  // draws each script that the shipped fonts cover.
  W.configure_fonts(dez.fonts.filter(font => font.weight === 400 && !font.display).map(font => font.path))
  await W.preload_submodules(["mathjax"])

  class Intro extends W.Scene {
    construct() {
      const circle = new W.Circle({ radius: 1.5, color: W.BLUE })
      const formula = new W.MathTex("e^{i\\pi} + 1 = 0").next_to(circle, W.DOWN)
      this.play(new W.Create(circle))
      this.play(new W.Write(formula))
      this.add(new W.Text("Euler").to_edge(W.UP))
      this.wait(1)
    }
  }

  const canvas = new Canvas(16, 16, { gpu: false })
  const frames = new FrameWriter(dez.outputFolder, "intro", { fps: 30, width: 1280, height: 720 })
  await W.render_scene_to_canvas(Intro, canvas, {
    quality: "-qm",
    realtime: false,
    useWebGL: false,
    onSceneReady(scene) {
      // Each frame of the scene goes through `add_frame` of its renderer;
      // a wait gives one call for all of its frames.
      const renderer = scene.renderer
      const addFrame = renderer.add_frame.bind(renderer)
      renderer.add_frame = (frame, count = 1) => {
        const skipped = renderer.skip_animations
        addFrame(frame, count)
        if (!skipped) for (let i = 0; i < count; i++) frames.add(canvas)
      }
    }
  })
  frames.end()
  return "Made intro.mp4."
}
```

- `quality` sets the size of the canvas and the frame rate: `-ql` 854×480 at 15 fps, `-qm` 1280×720 at 30 fps, `-qh`
  1920×1080 at 60 fps, `-q4k` 3840×2160 at 60 fps. Give `FrameWriter` the same `fps`, `width`, and `height`.
- Always `realtime: false` (else the run waits for the time of each frame) and `useWebGL: false` (the run has no
  GPU). Make the canvas with `{ gpu: false }`; Wanim sets its size.
- `background: "#ffffff"` in the options changes the background (black by default).
- Call `configure_fonts` before the first `Text`, `MarkupText`, or `Paragraph`. Wanim takes each character from the
  first font of the chain that has it. A chain with one bold or poster font (`dez.fonts` entries with
  `weight: 700` or `display: true`) first draws all of its text in that face.
- `await preload_submodules(["mathjax"])` before the first `MathTex` or `Tex`. MathJax draws a formula as paths,
  with no font of the chain.
- In `js_eval`, the code is the body of a function: put the scene class in it, and the same lines with
  `await import(...)` in place of the imports.

## Known limits of Wanim 0.1.3

- `MarkupText`: `<sub>` text draws above the line and `<sup>` text below it, both at the full size. `<b>`, `<i>`,
  and a font name do not change the face: every glyph is of the one chain. Use `MathTex` for exponents and indices.
- `render_scene_to_canvas` writes no file: only the `add_frame` hook above gives the frames.

Read `/libs/dez-media/SKILL.md` for the rules of a frame sequence, and `/libs/skia-canvas/SKILL.md` for the canvas.
