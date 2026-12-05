import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startApp, type RunningApp } from './harness/app'
import { click, consoleErrors, elementCenter, openHistoryPanel, pointerShiftClickAt, resetConsoleErrors, screenshotOnFailure, waitFor, waitForValue } from './harness/dom'
import { makeConversation, seedConversation, seedRawAppState } from './harness/fixtures'
import { replyText, sendChatReply, startChatMock, type MockServer } from './harness/mockServer'
import { createSession, destroySession, type E2EBrowser } from './harness/session'
import { activeConversationId, activeTabStreaming, editorSelection, maskPillDuration, newTab, openPicker, pickerRows, pickModel, pressRolePill, rolePillHeights, savedPillLines, sbpCall, setCaret, submit, threadSections, waitForThread } from './harness/thread'

// The model on agent role pills, the model names in history rows, the
// tooltips of the models (the id, then the pretty name) in the model picker
// and on the pills, and the provider and the model in the model button of
// the bottom bar, driven through the real app against a mock
// OpenAI-compatible server in this process.
//
// One custom provider ("Mock Provider") has three named config models. Its id
// is a UUID, as the id of a provider added in Settings is, so a check can see
// that no row shows it. Its model ids hold a `/`, as OpenRouter ids do, so
// the `provider/model` key in pills and files has two slashes.
// `fetchModels: false` keeps the model list to the config, so the mock serves
// only its chat requests. A second one ("Readable Provider") lists two models
// from the mock's model list: one named by its id with a readable name at
// `model_spec.name`, as Venice's list does (`modelReadableName`), and one
// with a pretty `name` and no readable name, as OpenRouter's list does.
//
// One app session serves the whole file. The tests from the model switch
// on run in order in one tab: each builds on the replies of the one before.

/** The model part of an agent role pill. */
interface ChipView {
  key: string
  name: string
  provider: string | null
  switched: boolean
  streaming: boolean
  title: string
  ariaLabel: string
}

interface HistoryRowView {
  model: string | null
  provider: string | null
  key: string | null
  /** `textContent` of the meta line: the spans join with no space, and the
   *  `·` before the provider name is CSS. */
  meta: string
}

interface SeparatorView {
  index: number
  role: string
  chip: ChipView | null
}

/** The model button of the bottom bar. */
interface ModelButtonView {
  /** The text of the provider tag; null with no tag. */
  provider: string | null
  /** Whether the tag has the form of an unknown provider. */
  unknown: boolean
  name: string
  /** Whether the tag ends left of the model name. */
  providerFirst: boolean
  title: string | null
  ariaLabel: string | null
  /** `textContent` of the whole button. */
  text: string
}

/** A model of the spec. */
interface TestModel {
  key: string
  modelId: string
  /** What a picker row and a pill show for the model. */
  name: string
  /** How a tooltip names the model: the id, then the pretty name in
   *  parentheses; only the id for a model with no name but its id. */
  tooltipName: string
}

const PROVIDER = { id: '6f1d2c3b-8a47-4e5f-9b10-2c3d4e5f6a7b', name: 'Mock Provider' }
const ALPHA: TestModel = { key: `${PROVIDER.id}/acme/alpha`, modelId: 'acme/alpha', name: 'Alpha One', tooltipName: 'acme/alpha (Alpha One)' }
const BETA: TestModel = { key: `${PROVIDER.id}/acme/beta`, modelId: 'acme/beta', name: 'Beta Two', tooltipName: 'acme/beta (Beta Two)' }
// Its name is wider than the editor column, so its pill must shrink the name.
const LONG_NAME = 'Gamma Extended Preview Edition With An Extremely Long Display Name That Never Fits On One Editor Line'
const LONG: TestModel = { key: `${PROVIDER.id}/acme/long`, modelId: 'acme/long', name: LONG_NAME, tooltipName: `acme/long (${LONG_NAME})` }
// A model of a provider that was deleted: Dez knows no name for it, so the
// id stands in, and the tooltips show only the id.
const GONE_PROVIDER_ID = '0b7c6a52-5f2e-4c1d-9a8b-3e4f5a6b7c8d'
const GONE = { key: `${GONE_PROVIDER_ID}/old-model`, providerId: GONE_PROVIDER_ID, modelId: 'old-model', name: 'old-model', tooltipName: 'old-model' }
// A model of the second provider: its list entry has no `name`, so the id is
// its name, and the tooltips show the readable name after it.
const READABLE_PROVIDER = { id: 'readable', name: 'Readable Provider' }
const READABLE = {
  key: `${READABLE_PROVIDER.id}/acme-two-v2`,
  modelId: 'acme-two-v2',
  name: 'acme-two-v2',
  readableName: 'Acme Two',
  tooltipName: 'acme-two-v2 (Acme Two)',
}
// The other model of the second provider: its list entry has a pretty `name`
// and no readable name. No row and no pill shows its id; the tooltips do,
// before that name.
const PRETTY: TestModel = {
  key: `${READABLE_PROVIDER.id}/acme/pretty-v1`,
  modelId: 'acme/pretty-v1',
  name: 'Acme: Pretty One',
  tooltipName: 'acme/pretty-v1 (Acme: Pretty One)',
}

// What the model part of a pill must show. The title and the aria-label
// list the same facts; the aria-label (on the model part, so the role word
// and the thinking triangle stay readable) labels the model and the
// provider, and says "Generating" while the reply streams. Both name the
// model as every model tooltip does (`tooltipName`).
function expectedChip (
  model: TestModel,
  provider: string | null,
  options: { switchedFrom?: string, streaming?: boolean } = {}
): ChipView {
  const providerText = provider ?? 'Unknown provider'
  const switched = options.switchedFrom ? [`Switched from ${options.switchedFrom}`] : []
  const streaming = options.streaming ?? false
  return {
    key: model.key,
    name: model.name,
    provider,
    switched: options.switchedFrom !== undefined,
    streaming,
    title: [model.tooltipName, providerText, model.key, ...switched].join('\n'),
    ariaLabel: [`Model: ${model.tooltipName}`, `Provider: ${providerText}`, model.key, ...switched, ...(streaming ? ['Generating'] : [])].join(', '),
  }
}

interface MockState {
  /** The `model` of each chat request, in order. */
  chatModels: string[]
  /** When set, the next reply sends its tokens, then waits for this
   *  promise before it ends the stream. */
  hold: Promise<void> | null
}

// What the model button of the bottom bar must show for `model` of a
// provider named `provider` (null: unknown). Its title tells the facts of
// the pill's title, and its aria-label names the model and the provider.
// Its text is only the tag and the name, so it never holds a provider id.
function expectedModelButton (model: { key: string, name: string, tooltipName: string }, provider: string | null): ModelButtonView {
  const providerText = provider ?? 'Unknown provider'
  return {
    provider: providerText,
    unknown: provider === null,
    name: model.name,
    providerFirst: true,
    title: [model.tooltipName, providerText, model.key].join('\n'),
    ariaLabel: `Model: ${model.tooltipName}, Provider: ${providerText}`,
    text: `${providerText}${model.name}`,
  }
}

describe('model names', () => {
  let app: RunningApp
  let browser: E2EBrowser
  let server: MockServer
  const mock: MockState = { chatModels: [], hold: null }

  // Every role separator of the active editor, with the model part of its
  // pill.
  async function separators (): Promise<SeparatorView[]> {
    return browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.cm-content .dez-role-separator')).map((separator) => {
        const pill = separator.querySelector<HTMLElement>('.dez-role-separator__label')
        const key = pill?.dataset.modelKey
        return {
          index: Number(separator.dataset.sectionIndex),
          role: separator.dataset.role ?? '',
          chip: pill && key !== undefined
            ? {
                key,
                name: pill.querySelector('.dez-role-separator__model-name')?.textContent ?? '',
                provider: pill.querySelector('.dez-role-separator__model-provider')?.textContent ?? null,
                switched: pill.dataset.switched === '1',
                streaming: pill.dataset.streaming === '1',
                title: pill.title,
                ariaLabel: pill.querySelector('.dez-role-separator__model')?.getAttribute('aria-label') ?? '',
              }
            : null,
        }
      })
    )
  }

  // The marker line of each section in the active tab's conversation file,
  // or null while the file does not exist. The reply time changes from run
  // to run, so its digits read as `#`.
  async function activeTabPillLines (): Promise<string[] | null> {
    return (await savedPillLines(app.home, await activeConversationId(browser)))?.map(maskPillDuration) ?? null
  }

  // The model part of the history row of each title in `titles`.
  async function historyRows (titles: string[]): Promise<Record<string, HistoryRowView>> {
    return browser.execute((wanted: string[]) => Object.fromEntries(
      Array.from(document.querySelectorAll('.history-row'))
        .map((row) => [row.querySelector('h3')?.textContent ?? '', row] as const)
        .filter(([title]) => wanted.includes(title))
        .map(([title, row]) => [title, {
          model: row.querySelector('.history-row-model-name')?.textContent ?? null,
          provider: row.querySelector('.history-row-model-provider')?.textContent ?? null,
          key: row.querySelector('.history-row-model')?.getAttribute('title') ?? null,
          meta: row.querySelector('.history-row-meta')?.textContent ?? '',
        }])
    ), titles)
  }

  // The model button of the bottom bar.
  async function modelButton (): Promise<ModelButtonView> {
    return browser.execute(() => {
      const button = document.querySelector<HTMLElement>('.model-selector-btn')
      const tag = button?.querySelector<HTMLElement>('.model-selector-provider') ?? null
      const name = button?.querySelector<HTMLElement>('.model-selector-label') ?? null
      return {
        provider: tag?.textContent ?? null,
        unknown: tag?.classList.contains('model-selector-provider--unknown') ?? false,
        name: name?.textContent ?? '',
        providerFirst: tag !== null && name !== null && tag.getBoundingClientRect().right <= name.getBoundingClientRect().left,
        title: button?.getAttribute('title') ?? null,
        ariaLabel: button?.getAttribute('aria-label') ?? null,
        text: button?.textContent ?? '',
      }
    })
  }

  // Saves the first provider of the spec with the name `name`.
  async function renameProvider (name: string): Promise<void> {
    const providers = await sbpCall(browser, 'dez.model/customProviders/list') as Array<{ id: string }>
    const config = providers.find((provider) => provider.id === PROVIDER.id)
    await sbpCall(browser, 'dez.controller/providers/save', { ...config, name })
  }

  beforeAll(async () => {
    // Answers the chat requests of both providers, records their models, and
    // gives the second provider its model list.
    server = await startChatMock(['/mock/v1/chat/completions', `/${READABLE_PROVIDER.id}/v1/chat/completions`], async (_req, res, body) => {
      const model = String(JSON.parse(body).model)
      mock.chatModels.push(model)
      const hold = mock.hold
      mock.hold = null
      await sendChatReply(res, model, { hold })
    }, {
      [`/${READABLE_PROVIDER.id}/v1/models`]: {
        data: [
          { id: READABLE.modelId, model_spec: { name: READABLE.readableName } },
          { id: PRETTY.modelId, name: PRETTY.name },
        ],
      },
    })
    app = await startApp()
    try {
      await seedRawAppState(app.home, {
        customProviders: [{
          id: PROVIDER.id,
          name: PROVIDER.name,
          baseUrl: `${server.url}/mock/v1`,
          fetchModels: false,
          models: [{ id: ALPHA.modelId, name: ALPHA.name }, { id: BETA.modelId, name: BETA.name }, { id: LONG.modelId, name: LONG.name }],
        }, {
          id: READABLE_PROVIDER.id,
          name: READABLE_PROVIDER.name,
          baseUrl: `${server.url}/${READABLE_PROVIDER.id}/v1`,
          fetchModels: true,
          models: [],
          modelReadableName: { path: 'model_spec.name' },
        }],
      })
      await seedConversation(app.home, makeConversation({
        id: 'seeded',
        title: 'Seeded',
        sections: [
          { role: 'user', nodes: [{ kind: 'text', text: 'First question' }] },
          { role: 'agent', nodes: [{ kind: 'text', text: 'Alpha answer' }], model: { providerId: PROVIDER.id, modelId: ALPHA.modelId } },
          { role: 'user', nodes: [{ kind: 'text', text: 'Second question' }] },
          // Saved before agent pills had a model.
          { role: 'agent', nodes: [{ kind: 'text', text: 'Legacy answer' }] },
          { role: 'user', nodes: [{ kind: 'text', text: 'Third question' }] },
          // Its provider was deleted.
          { role: 'agent', nodes: [{ kind: 'text', text: 'Orphan answer' }], model: { providerId: GONE.providerId, modelId: GONE.modelId } },
          { role: 'user', nodes: [{ kind: 'text', text: 'Fourth question' }] },
          { role: 'agent', nodes: [{ kind: 'text', text: 'Long answer' }], model: { providerId: PROVIDER.id, modelId: LONG.modelId } },
        ],
      }))
      // The header `model:` is what the history row shows.
      await seedConversation(app.home, makeConversation({
        id: 'history-custom',
        title: 'Custom provider chat',
        sections: [{ role: 'user', nodes: [{ kind: 'text', text: 'Custom question' }] }],
        activeModel: { providerId: PROVIDER.id, modelId: ALPHA.modelId, modelName: ALPHA.name },
      }))
      await seedConversation(app.home, makeConversation({
        id: 'history-orphan',
        title: 'Deleted provider chat',
        sections: [{ role: 'user', nodes: [{ kind: 'text', text: 'Orphan question' }] }],
        activeModel: { providerId: GONE.providerId, modelId: GONE.modelId, modelName: GONE.modelId },
      }))
      await seedConversation(app.home, makeConversation({
        id: 'history-none',
        title: 'No model chat',
        sections: [{ role: 'user', nodes: [{ kind: 'text', text: 'Plain question' }] }],
      }))
      browser = await createSession(app.binary, app.port)
    } catch (err) {
      await app.stop()
      throw err
    }
    await waitFor(browser, 'header.tab-bar', 60_000)
  })

  beforeEach(async () => {
    await resetConsoleErrors(browser)
  })

  afterEach(async (ctx) => {
    await screenshotOnFailure(browser, ctx)
    if (ctx.task.result?.state === 'fail') return
    expect(await consoleErrors(browser)).toEqual([])
  })

  afterAll(async () => {
    await destroySession(browser)
    await app?.stop()
    await server?.stop()
  })

  it('shows the saved model of each response in a saved conversation', async () => {
    await sbpCall(browser, 'dez.model/tabs/openConversation', 'seeded')
    // The legacy pill has no model. The unknown provider has no provider
    // label, and the model id stands in for the model name. Its response
    // follows an Alpha One response, so it shows the switch cue.
    await waitForValue(browser, 'separators', separators, [
      { index: 1, role: 'agent', chip: expectedChip(ALPHA, PROVIDER.name) },
      { index: 2, role: 'user', chip: null },
      { index: 3, role: 'agent', chip: null },
      { index: 4, role: 'user', chip: null },
      {
        index: 5,
        role: 'agent',
        chip: expectedChip(GONE, null, { switchedFrom: `${ALPHA.name} (${PROVIDER.name})` }),
      },
      { index: 6, role: 'user', chip: null },
      { index: 7, role: 'agent', chip: expectedChip(LONG, PROVIDER.name, { switchedFrom: GONE.modelId }) },
    ])
    // A pill with a model is as tall as one without, so a separator does
    // not move when a stream stamps a model on its pill. The long model
    // name shrinks: it wraps neither the role word nor the name.
    const [first, ...rest] = await rolePillHeights(browser)
    expect(rest).toHaveLength(6)
    for (const height of rest) expect(height).toBeCloseTo(first, 1)
  })

  it('shows the model id, then the pretty name of the model, as the tooltip of each picker row', async () => {
    await openPicker(browser)
    // The model button toggles the picker, so the next test's `pickModel`
    // needs it closed even when a check here fails.
    try {
      // The shown name and the tooltip of each model row. A row shows the
      // pretty name of its model and no id, and it may cut a long name off;
      // its tooltip shows the id and all of the name. A model named by its
      // id shows the id, and its tooltip adds the readable name.
      await waitForValue(browser, 'picker rows', async () => (await pickerRows(browser))
        .filter((row) => row.kind === 'model')
        .map((row) => ({ name: row.text, title: row.title })), [
        { name: ALPHA.name, title: ALPHA.tooltipName },
        { name: BETA.name, title: BETA.tooltipName },
        { name: LONG.name, title: LONG.tooltipName },
        { name: READABLE.name, title: READABLE.tooltipName },
        { name: PRETTY.name, title: PRETTY.tooltipName },
      ])
    } finally {
      await click(browser, '.model-selector-btn')
    }
    await waitForValue(browser, 'picker closed', () => browser.execute(() => document.querySelector('.model-dropdown') === null), true)
  })

  it('labels each response with the model that wrote it across a model switch', async () => {
    await newTab(browser)
    await pickModel(browser, PROVIDER.name, ALPHA.name)
    await submit(browser, 'Hello alpha')
    await waitForThread(browser, [
      { role: 'user', text: 'Hello alpha' },
      { role: 'agent', text: replyText(ALPHA.modelId) },
      { role: 'user', text: '' },
    ])
    await pickModel(browser, PROVIDER.name, BETA.name)
    await submit(browser, 'Now beta')
    await waitForThread(browser, [
      { role: 'user', text: 'Hello alpha' },
      { role: 'agent', text: replyText(ALPHA.modelId) },
      { role: 'user', text: 'Now beta' },
      { role: 'agent', text: replyText(BETA.modelId) },
      { role: 'user', text: '' },
    ])
    expect(mock.chatModels).toEqual([ALPHA.modelId, BETA.modelId])

    await waitForValue(browser, 'separators', separators, [
      { index: 1, role: 'agent', chip: expectedChip(ALPHA, PROVIDER.name) },
      { index: 2, role: 'user', chip: null },
      { index: 3, role: 'agent', chip: expectedChip(BETA, PROVIDER.name, { switchedFrom: `${ALPHA.name} (${PROVIDER.name})` }) },
      { index: 4, role: 'user', chip: null },
    ])
    // The editor writes its section data back to the store on each edit of
    // the user (here, the second message), so this also shows that the model
    // stamped at stream start reached the editor and survived the edits.
    await waitForValue(browser, 'saved pills', activeTabPillLines, [
      '<dez:pill type="user"/>',
      `<dez:pill type="agent" model="${ALPHA.key}" duration-ms="#"/>`,
      '<dez:pill type="user"/>',
      `<dez:pill type="agent" model="${BETA.key}" duration-ms="#"/>`,
      '<dez:pill type="user"/>',
    ])
  })

  it('keeps the model of a response through a role toggle', async () => {
    // A Shift+click on the model name makes the Alpha One response a user
    // section, as one anywhere on the pill does: it shows no model, and the
    // file drops its model. Beta Two then has no earlier model to switch
    // from. The click keeps the caret where it was and selects nothing.
    await setCaret(browser, 3)
    await pointerShiftClickAt(browser, await elementCenter(browser, '.cm-content .dez-role-separator[data-section-index="1"] .dez-role-separator__model-name'))
    await waitForValue(browser, 'separators as user', separators, [
      { index: 1, role: 'user', chip: null },
      { index: 2, role: 'user', chip: null },
      { index: 3, role: 'agent', chip: expectedChip(BETA, PROVIDER.name) },
      { index: 4, role: 'user', chip: null },
    ])
    expect(await editorSelection(browser)).toEqual({ anchor: 3, head: 3 })
    await waitForValue(browser, 'saved pills as user', activeTabPillLines, [
      '<dez:pill type="user"/>',
      '<dez:pill type="user"/>',
      '<dez:pill type="user"/>',
      `<dez:pill type="agent" model="${BETA.key}" duration-ms="#"/>`,
      '<dez:pill type="user"/>',
    ])

    // Back to agent: the section still knows its model.
    await pressRolePill(browser, 1, '.dez-role-separator__label', { shiftKey: true })
    await waitForValue(browser, 'separators as agent', separators, [
      { index: 1, role: 'agent', chip: expectedChip(ALPHA, PROVIDER.name) },
      { index: 2, role: 'user', chip: null },
      { index: 3, role: 'agent', chip: expectedChip(BETA, PROVIDER.name, { switchedFrom: `${ALPHA.name} (${PROVIDER.name})` }) },
      { index: 4, role: 'user', chip: null },
    ])
    await waitForValue(browser, 'saved pills as agent', activeTabPillLines, [
      '<dez:pill type="user"/>',
      `<dez:pill type="agent" model="${ALPHA.key}" duration-ms="#"/>`,
      '<dez:pill type="user"/>',
      `<dez:pill type="agent" model="${BETA.key}" duration-ms="#"/>`,
      '<dez:pill type="user"/>',
    ])
  })

  it('keeps the role of a pill that a press lands on', async () => {
    // A press with no Shift on a pill with no thinking triangle does
    // nothing: it changes no role. The handler runs in the press, so a
    // change would show at once.
    await pressRolePill(browser, 1, '.dez-role-separator__model-name')
    await pressRolePill(browser, 2)
    expect(await separators()).toEqual([
      { index: 1, role: 'agent', chip: expectedChip(ALPHA, PROVIDER.name) },
      { index: 2, role: 'user', chip: null },
      { index: 3, role: 'agent', chip: expectedChip(BETA, PROVIDER.name, { switchedFrom: `${ALPHA.name} (${PROVIDER.name})` }) },
      { index: 4, role: 'user', chip: null },
    ])
  })

  it('marks the pill of the streaming response as generating', async () => {
    let release = (): void => {}
    mock.hold = new Promise<void>((resolve) => { release = resolve })
    try {
      await submit(browser, 'Hold on')
      // The mock has sent every token and holds the stream open.
      await waitForValue(browser, 'held reply', async () => (await threadSections(browser))[5]?.text ?? null, replyText(BETA.modelId))
      expect(await activeTabStreaming(browser)).toBe(true)
      await waitForValue(browser, 'separators while streaming', separators, [
        { index: 1, role: 'agent', chip: expectedChip(ALPHA, PROVIDER.name) },
        { index: 2, role: 'user', chip: null },
        { index: 3, role: 'agent', chip: expectedChip(BETA, PROVIDER.name, { switchedFrom: `${ALPHA.name} (${PROVIDER.name})` }) },
        { index: 4, role: 'user', chip: null },
        { index: 5, role: 'agent', chip: expectedChip(BETA, PROVIDER.name, { streaming: true }) },
      ])
    } finally {
      release()
    }

    await waitForThread(browser, [
      { role: 'user', text: 'Hello alpha' },
      { role: 'agent', text: replyText(ALPHA.modelId) },
      { role: 'user', text: 'Now beta' },
      { role: 'agent', text: replyText(BETA.modelId) },
      { role: 'user', text: 'Hold on' },
      { role: 'agent', text: replyText(BETA.modelId) },
      { role: 'user', text: '' },
    ])
    await waitForValue(browser, 'separators after the stream', async () => (await separators()).find((separator) => separator.index === 5) ?? null, {
      index: 5,
      role: 'agent',
      chip: expectedChip(BETA, PROVIDER.name),
    })
  })

  it('shows provider and model names, never a provider id, in history rows', async () => {
    await openHistoryPanel(browser)
    // The deleted provider has no name, so its row shows only the model id.
    // The title keeps the raw key. A conversation without a header model
    // shows "No model".
    const titles = ['Custom provider chat', 'Deleted provider chat', 'No model chat']
    await waitForValue(browser, 'history rows', () => historyRows(titles), {
      'Custom provider chat': { model: ALPHA.name, provider: PROVIDER.name, key: ALPHA.key, meta: `${ALPHA.name}${PROVIDER.name}1 message` },
      'Deleted provider chat': { model: GONE.modelId, provider: null, key: GONE.key, meta: `${GONE.modelId}1 message` },
      'No model chat': { model: null, provider: null, key: null, meta: 'No model1 message' },
    })

    // A rename updates the open panel.
    await renameProvider('Renamed Provider')
    await waitForValue(browser, 'renamed history row', async () => (await historyRows(['Custom provider chat']))['Custom provider chat'], {
      model: ALPHA.name,
      provider: 'Renamed Provider',
      key: ALPHA.key,
      meta: `${ALPHA.name}Renamed Provider1 message`,
    })
    await click(browser, '.history-close')
  })

  it('shows the readable name after the id in the tooltip of a response pill', async () => {
    await newTab(browser)
    await pickModel(browser, READABLE_PROVIDER.name, READABLE.modelId)
    await submit(browser, 'Hello readable')
    await waitForThread(browser, [
      { role: 'user', text: 'Hello readable' },
      { role: 'agent', text: replyText(READABLE.modelId) },
      { role: 'user', text: '' },
    ])
    // The pill shows the id; only its tooltip names the readable name.
    await waitForValue(browser, 'separators', separators, [
      { index: 1, role: 'agent', chip: expectedChip(READABLE, READABLE_PROVIDER.name) },
      { index: 2, role: 'user', chip: null },
    ])
  })

  it('shows the provider before the model name in the bottom bar', async () => {
    // The test of the history rows renamed the provider.
    await renameProvider(PROVIDER.name)
    await newTab(browser)
    await pickModel(browser, PROVIDER.name, ALPHA.name)
    await waitForValue(browser, 'model button', modelButton, expectedModelButton(ALPHA, PROVIDER.name))

    // A rename shows at once.
    try {
      await renameProvider('Renamed Provider')
      await waitForValue(browser, 'renamed model button', modelButton, expectedModelButton(ALPHA, 'Renamed Provider'))
    } finally {
      await renameProvider(PROVIDER.name)
    }

    // A model named by its id: the button shows the id, and its title adds
    // the readable name.
    await pickModel(browser, READABLE_PROVIDER.name, READABLE.modelId)
    await waitForValue(browser, 'readable model button', modelButton, expectedModelButton(READABLE, READABLE_PROVIDER.name))

    // A model of a deleted provider: the tag tells that the provider is
    // unknown, and only the title holds the provider id, in the key.
    await sbpCall(browser, 'dez.model/setActiveModel', GONE.providerId, GONE.modelId, GONE.modelId)
    await waitForValue(browser, 'unknown provider model button', modelButton, expectedModelButton(GONE, null))
  })
})
