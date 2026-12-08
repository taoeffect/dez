import nanogptAudioList from './nanogptCatalog.audio.fixture.json'
import nanogptImageList from './nanogptCatalog.image.fixture.json'
import nanogptVideoList from './nanogptCatalog.video.fixture.json'
import type { ModelDisplayNames, ProviderInfo } from './types'

/** Unit tests only: the entry of the model `id` in the fixture of the
 *  NanoGPT video list. */
export function nanogptVideoEntry(id: string): unknown {
  const entry = nanogptVideoList.data.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`The video fixture has no model ${id}.`)
  return entry
}

/** Unit tests only: the entry of the model `id` in the fixture of the
 *  NanoGPT audio list. */
export function nanogptAudioEntry(id: string): unknown {
  const entry = nanogptAudioList.data.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`The audio fixture has no model ${id}.`)
  return entry
}

/** Unit tests only: the entry of the model `id` in the fixture of the
 *  NanoGPT image list. */
export function nanogptImageEntry(id: string): unknown {
  const entry = nanogptImageList.data.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`The image fixture has no model ${id}.`)
  return entry
}

/** Unit tests only: the info of a custom OpenAI-format provider with no
 *  thinking, configured (with a key) unless `configured` is false. */
export function providerInfo(id: string, name: string, configured = true): ProviderInfo {
  return { id, name, builtIn: false, auth: 'apiKey', apiFormat: 'openai', baseUrl: 'http://localhost/v1', hasKey: configured, configured, supportsThinking: false }
}

/** Unit tests only: today in the local time zone, as an ISO date. A data
 *  file's check days are not after it. */
export function today(): string {
  const now = new Date()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}

/** Unit tests only: the names of the models (`dez.provider/modelDisplayNames`):
 *  the model names and the readable names by `modelRefKey`, and the
 *  provider names by provider id. */
export function displayNames(models: Record<string, string> = {}, providers: Record<string, string> = {}, readableNames: Record<string, string> = {}): ModelDisplayNames {
  return { models: new Map(Object.entries(models)), providers: new Map(Object.entries(providers)), readableNames: new Map(Object.entries(readableNames)) }
}

/** Unit tests only: the error that `call` throws; undefined when it throws
 *  none. The class of an error tells which text the user gets
 *  (`explainedProviderError`), so a test compares the whole error. */
export function thrownError(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return error
  }
  return undefined
}
