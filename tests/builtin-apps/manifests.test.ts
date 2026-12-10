import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BUILT_IN_SYSTEM_PROMPT } from '../../src/model/systemPrompt'
import { runNativeCanvas } from '../../src/model/tools/appInvoke'
import { isAppName, isBuiltInApp, MAX_DESCRIPTION_LENGTH, parseAppManifest } from '../../src/model/tools/appManifest'
import { APPS_TOOL, appsPath, SHIPPED_LIBRARIES } from '../../src/model/tools/appsTool'
import { AUDIO_TOOL } from '../../src/model/tools/audioTool'
import { IMAGE_TOOL } from '../../src/model/tools/imageTool'
import { asksForDecode, manifestDecode } from '../../src/model/tools/inputDecode'
import { TOOL_DEFINITIONS } from '../../src/model/tools/registry'
import { parseSubcommandCall } from '../../src/model/tools/subcommands'
import { CONVERSATION_ID } from '../../src/model/tools/testing'
import { VIDEO_TOOL } from '../../src/model/tools/videoTool'

const FOLDER = new URL('../../src-tauri/builtin-apps/', import.meta.url)
const names = readdirSync(FOLDER)

// Dez lists, reads, and runs each folder of builtin-apps/ as an app of
// /apps/ (`pathOf`, appsTool.ts), and refuses a run of a built-in app
// whose manifest it cannot read.
describe('the built-in apps that Dez ships', () => {
  it.each(names)('%s has a name of a built-in app, a manifest of a script app, a main.ts, and a decode of its inputs or the native canvas', (name) => {
    expect(isAppName(name) && isBuiltInApp(name)).toBe(true)
    const manifest = parseAppManifest(readFileSync(new URL(`${name}/manifest.json`, FOLDER), 'utf8'))
    if (manifest === null) throw new Error(`${name}/manifest.json is not valid.`)
    expect(manifest).toMatchObject({ name, kind: 'script' })
    expect(manifest.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH)
    expect(existsSync(new URL(`${name}/main.ts`, FOLDER))).toBe(true)
    const path = (file: string) => appsPath(`/apps/${name}${file}`, 'path', CONVERSATION_ID)
    const decode = manifestDecode(manifest, path('/manifest.json'))
    const draws = runNativeCanvas({ app: path(''), manifest: path('/manifest.json') }, manifest)
    // An app that measures clips gets them decoded; an app that draws
    // with the native canvas takes no clip. dez-font-preview has neither:
    // it reads its font inputs as they are.
    if (name === 'dez-font-preview') expect(decode === null && !draws).toBe(true)
    else expect(draws ? decode === null : decode !== null && asksForDecode(decode)).toBe(true)
  })

  // A text for a model that names an app that the bundle lacks (after a
  // rename or a delete) sends the model to a run that fails.
  it('are the only apps that the texts for a model name', () => {
    const helps = [APPS_TOOL, AUDIO_TOOL, IMAGE_TOOL, VIDEO_TOOL].flatMap((tool) => tool.subcommands.map(({ name }) => {
      const call = parseSubcommandCall(tool, { command: 'help', parameters: JSON.stringify({ command: name }) })
      if (call.kind !== 'text') throw new Error(`${tool.name} ${name}: the help call gave no text`)
      return call.text
    }))
    const texts = [BUILT_IN_SYSTEM_PROMPT, ...TOOL_DEFINITIONS.flatMap(({ description, parameters }) => [description, ...parameters.map((parameter) => parameter.description)]), ...helps]
    const named = new Set(texts.flatMap((text) => text.match(/\bdez-[a-z]+(?:-[a-z]+)*/g) ?? []))
    const shipped = [...names, ...SHIPPED_LIBRARIES.map(({ name }) => name)]
    // The texts name dez-captions, so the search finds the names.
    expect(named).toContain('dez-captions')
    expect([...named].filter((name) => !shipped.includes(name))).toEqual([])
  })
})
