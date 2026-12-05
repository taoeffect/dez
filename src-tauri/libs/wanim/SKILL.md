# wanim

Manim-style animations in JavaScript (npm `@wanimjs/wanim` 0.1.3, MIT): shapes, text, TeX formulas, graphs, and
their animations, drawn on a canvas. `renderScene` of `dez-media/scene` renders a scene into the frames of a clip.
Wanim itself writes no video file.

## Where it works

In `js_eval`, and in a script app whose `manifest.json` has `"native": ["skia-canvas"]`: Wanim draws on a canvas of
skia-canvas, and it imports modules of Node (`node:fs`). A UI page cannot load it.

`js_eval` loads it with `const W = await import("wanim")`. A script app imports it by name:
`import * as W from "wanim"` (`@wanimjs/wanim` is the same module). It also loads `numpy-ts` (arrays) and
`opentype.js` (font files), which a run can import by name too.

The TypeScript types are in `/libs/wanim/dist/`: `index.d.ts`, and one `.d.ts` file next to each module. Read them
for the exact names and options (`apps read`, `apps grep`). The names follow Manim Community: `Circle`, `Square`,
`Text`, `MathTex`, `Axes`, `Create`, `Write`, `FadeIn`, `Transform`, `next_to`, `to_edge`, `UP`, `BLUE`.

## A scene to a clip

```ts
import { renderScene } from "dez-media/scene"
import * as W from "wanim"

class Euler extends W.Scene {
  construct() {
    const circle = new W.Circle({ radius: 1.5, color: W.BLUE })
    const formula = new W.MathTex("e^{i\\pi} + 1 = 0").next_to(circle, W.DOWN)
    this.play(new W.Create(circle))
    this.play(new W.Write(formula))
    this.add(new W.Text("Euler").to_edge(W.UP))
    this.wait(1)
  }
}

export default async function main(parameters, dez) {
  const clip = await renderScene(Euler, dez, { quality: "-qm" })
  return `Made the clip Euler: ${clip.frames} frames.`
}
```

`renderScene` sets the fonts and loads MathJax, renders the scene on a canvas of skia-canvas, and writes each frame
of the scene into a frame sequence, which Dez encodes into one clip. Read `/libs/dez-media/SKILL.md` (Scenes of
Wanim) for its options (the size, the frame rate, a clear background), the frame count, the time of a render, and
a script app of many scenes.

- Make each object in `construct`: a `Text` that the code makes before `renderScene` runs has no font, and fails.
- The background is black: set another with `this.camera.background_color = "#ffffff"` in `construct`.
- Text draws with the fonts that Dez ships (`dez.fonts`, Noto Sans first). A `Text` takes the family that it names
  first (`new W.Text("Hi", { font: "Noto Sans Light" })`, `<span font_family="JetBrains Mono">`), then each family
  in the order of `dez.fonts`, and in a family the face of the nearest weight (`{ weight: W.BOLD }`, `<b>`): the
  first face that has a character draws it. The poster fonts (Anton, Bebas Neue, Montserrat ExtraBold, Montserrat
  Black) draw only text that names them, as `{ font: "Montserrat Black" }`. `<tt>` draws with JetBrains Mono.
- `<sub>`, `<sup>`, `<big>`, and `<small>` of a `MarkupText` draw at the size and on the line that Manim gives.
- MathJax draws a `MathTex` or a `Tex` as paths. A character that MathJax has no path for (`\text{café}`, `✔`,
  `\mathbb{1}`) draws with the fonts of a `Text`. `MathTex` sets its formula in display style, as `align*` of LaTeX
  does: the limits of `\sum` go below and above it.
- In `js_eval`, the code is the body of a function: put the scene class in it, and load the modules with
  `const W = await import("wanim")` and `const { renderScene } = await import("dez-media/scene")`.
- `render_scene_to_canvas` of Wanim draws on a canvas, but it writes no file: use `renderScene` for a clip.

## Known limits of Wanim 0.1.3

- No italic face: `<i>` and `{ slant: W.ITALIC }` draw upright text.
- `MarkupText` draws each run at the size of the whole text: a `size`, `font_size`, or `rise` of a `<span>` does
  nothing. Use `<big>`, `<small>`, `<sub>`, and `<sup>`, or one `MarkupText` for each size.
- A character above U+FFFF (`𝟙`, most emoji) in a `Text` draws as two empty boxes: put it in a `MathTex`.
- In a `MathTex`, a character that MathJax has no path for takes the width that MathJax guesses for it, so a wide
  one (`✔`) can touch the character after it.

Read `/libs/dez-media/SKILL.md` for the rules of a frame sequence, and `/libs/skia-canvas/SKILL.md` for the canvas.
