import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { APP_RUN_DEFAULT_SECONDS } from '../../src/model/tools/appsTool'
import { appsCall, seedApp } from './harness/apps'
import { consoleErrors, resetConsoleErrors, screenshotOnFailure } from './harness/dom'
import { appFilePath, filesIn, storedFileName } from './harness/fixtures'
import { runToolJob } from './harness/jobs'
import { expectRunsEnded } from './harness/jsEval'
import { startMockProviderApp, takeRequest, type MockProviderApp } from './harness/mockProviderApp'
import { mockChatPath, sendChatReply, type HeldRequest, type MockProvider } from './harness/mockServer'
import { mediaFacts, programRun } from './harness/programs'
import type { E2EBrowser } from './harness/session'
import { endedReply, newTab, submit } from './harness/thread'

// Frame tests of Wanim and dez-media/scene against Manim Community. Two
// scenes of an explainer video that Manim CE rendered (the reference) are
// ported to JavaScript in fixtures/explainer/, with each size, place,
// color, and time of the Python code. The real app renders each as a
// script app (`apps invoke`: the real Deno with skia-canvas and the
// shipped fonts), and the spec checks that:
// - each scene has the frame count of Manim, so each play and each wait
//   gives the frames that it gives in Manim, and Dez encodes all of them
//   into one H.264 clip of the size of the reference;
// - chosen frames are near the frames of Manim: text, `<sub>` markup,
//   shapes, fills, opacity, a rotation, and frames in the middle of an
//   animation (a caption cross-fade, a move). The measure is the mean
//   difference of the gray pixels at 320 × 180.
//
// The fonts differ: Noto Sans Mono and Montserrat of the reference are not
// shipped, so the port draws with JetBrains Mono and Noto Sans Bold. No
// frame is the same as that of Manim, so each frame has its own limit: its
// difference in the first green run (Linux arm64), plus about 1. A frame
// with only the background is 3 to 12 over each limit.
//
// The reference frames were taken once from the clips of Manim (local
// only: `primes/build/videos/v1_paraboloid/720p30/<scene>.mp4`, 1280 × 720
// at 30 fps) with the bundled ffmpeg:
//   dez-ffmpeg -i <scene>.mp4 -vf "select=eq(n\,<frame>),scale=320:180,format=gray" -frames:v 1 <scene>-<frame, 4 digits>.png
// The spec reads the frames of the clip of Dez with the same filters.
//
// A frame over its limit fails with its scene and its frame, and leaves the
// pair (Dez left, Manim right) in tests/e2e/artifacts/.

const CALLER: MockProvider = { id: 'caller', name: 'Caller Mock', modelId: 'caller-model', modelName: 'Caller Model' }
const CHAT_PATH = mockChatPath(CALLER)

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/explainer')
const ARTIFACTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'artifacts')
const APP = { name: 'explainer', description: 'Renders scenes of the reference.', kind: 'script' } as const
const APP_FILES = ['main.ts', 'explainer.js', 'v1.js']

const FRAME_FILTERS = 'scale=320:180,format=gray'
const FRAME_BYTES = 320 * 180
// A run ends, or fails, within the default time limit of an app run.
const RENDER_WAIT_MS = APP_RUN_DEFAULT_SECONDS * 1000 + 30_000

interface ReferenceFrame {
  frame: number
  limit: number
}

interface Scene {
  name: string
  frames: number
  reference: ReferenceFrame[]
}

const SCENES: Scene[] = [
  {
    name: 'V1SixK',
    frames: 964,
    // The lanes and a caption; the caption cross-fade during the growth of
    // the dots; all of the scene with the underlines and the legend.
    reference: [{ frame: 450, limit: 3.3 }, { frame: 658, limit: 3.7 }, { frame: 885, limit: 4.0 }],
  },
  {
    name: 'V1Diagonals',
    frames: 1242,
    // The formulas with `<sub>` and the panel; the move of the panel; the
    // rows of the solve with their marks, dots, and dimmed text; the turned
    // line on the table.
    reference: [{ frame: 420, limit: 4.3 }, { frame: 494, limit: 4.2 }, { frame: 820, limit: 4.5 }, { frame: 1180, limit: 5.6 }],
  },
]

function referencePath (scene: string, frame: number): string {
  return path.join(FIXTURE_DIR, `${scene}-${String(frame).padStart(4, '0')}.png`)
}

function meanDifference (a: Uint8Array, b: Uint8Array): number {
  let sum = 0
  for (let index = 0; index < a.length; index++) sum += Math.abs(a[index] - b[index])
  return sum / a.length
}

describe('explainer frames', () => {
  let setup: MockProviderApp
  let browser: E2EBrowser
  let videoDir: string

  // The request after the `jobs_wait` call comes when the render and its
  // encode end, later than the 10 s that `takeRequest` waits.
  async function chatRequest (): Promise<HeldRequest> {
    await browser.waitUntil(() => setup.mock.hasWaitingRequest(), { timeout: RENDER_WAIT_MS, interval: 100, timeoutMsg: 'no chat request after the render' })
    return takeRequest(setup, CHAT_PATH)
  }

  // The frame pair of a frame over its limit, side by side, for a look.
  async function writePair (clip: string, scene: string, frame: number): Promise<string> {
    await fs.promises.mkdir(ARTIFACTS_DIR, { recursive: true })
    const file = path.join(ARTIFACTS_DIR, `explainer-${scene}-${frame}-${Date.now()}.png`)
    programRun(setup.app, 'dez-ffmpeg', ['-v', 'error', '-i', clip, '-i', referencePath(scene, frame),
      '-filter_complex', `[0:v]select=eq(n\\,${frame}),${FRAME_FILTERS}[dez];[dez][1:v]hstack`, '-frames:v', '1', file])
    return file
  }

  beforeAll(async () => {
    setup = await startMockProviderApp(CALLER)
    browser = setup.browser
    videoDir = appFilePath(setup.app.home, 'assets', 'generated', 'video')
    const files = Object.fromEntries(await Promise.all(APP_FILES.map(async (name) => [name, await fs.promises.readFile(path.join(FIXTURE_DIR, name), 'utf8')])))
    await seedApp(appFilePath(setup.app.home, 'apps'), APP, { ...files, 'manifest.json': JSON.stringify({ ...APP, native: ['skia-canvas'] }) })
  })

  beforeEach(async () => {
    await newTab(browser)
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    await setup.mock.dropOpenReplies(browser)
  })

  afterAll(async () => {
    await setup?.stop()
  })

  for (const scene of SCENES) {
    it(`renders ${scene.name} with the ${scene.frames} frames of Manim, each chosen frame near that of Manim`, async () => {
      const before = await filesIn(videoDir)
      await submit(browser, `Render ${scene.name}.`)
      // The clip is intermediate, so that no player loads it.
      const run = await runToolJob(chatRequest, await chatRequest(), 'apps', 'call_render',
        appsCall('call_render', 'invoke', { name: APP.name, parameters: { scene: scene.name }, is_intermediate: true }))
      expect(run.result.status).toBe('finished')
      expect(JSON.parse(run.result.text.split('\n\n')[0])).toStrictEqual({ frames: scene.frames, fps: 30, width: 1280, height: 720 })
      await sendChatReply(run.next.reply, CALLER.modelName)
      await endedReply(browser)

      const made = (await filesIn(videoDir)).filter((name) => !before.includes(name))
      expect(made).toHaveLength(1)
      expect(made[0]).toMatch(storedFileName('mp4'))
      const clip = path.join(videoDir, made[0])
      expect(mediaFacts(setup.app, clip)).toStrictEqual({ streams: ['video h264 1280x720'], seconds: Math.round(scene.frames / 3) / 10 })

      const select = scene.reference.map(({ frame }) => `eq(n\\,${frame})`).join('+')
      const pixels = programRun(setup.app, 'dez-ffmpeg', ['-v', 'error', '-i', clip, '-vf', `select=${select},${FRAME_FILTERS}`,
        '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
      expect(pixels.length).toBe(scene.reference.length * FRAME_BYTES)
      const misses: string[] = []
      for (const [index, { frame, limit }] of scene.reference.entries()) {
        const referenceFile = referencePath(scene.name, frame)
        const reference = programRun(setup.app, 'dez-ffmpeg', ['-v', 'error', '-i', referenceFile, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
        // A short reference makes the difference NaN, which is over no limit.
        expect(reference.length, `${referenceFile} is not a 320 × 180 frame`).toBe(FRAME_BYTES)
        const difference = meanDifference(pixels.subarray(index * FRAME_BYTES, (index + 1) * FRAME_BYTES), reference)
        if (difference > limit) misses.push(`${scene.name} frame ${frame}: mean difference ${difference.toFixed(2)}, over ${limit} (${await writePair(clip, scene.name, frame)})`)
      }
      expect(misses).toStrictEqual([])
      await expectRunsEnded(setup)
      expect(await consoleErrors(browser)).toStrictEqual([])
    }, RENDER_WAIT_MS + 120_000)
  }
})
