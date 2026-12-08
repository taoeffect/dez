import sbp from '@sbp/sbp'
import { requestParts } from '../model/chat/incognito'
import type { MediaTagKind } from '../model/chat/mediaTags'
import { modelRefKey } from '../model/chat/modelRef'
import { chatRequestPrice } from '../model/chat/moneyLimit'
import { effectiveOutputs } from '../model/modelOutputs'
import { clipsText } from '../model/providers/clipInputs'
import { imagesText } from '../model/providers/clipImages'
import { missingValueProblem } from '../model/providers/modelParameters'
import { effectiveRequest, type ClipInputRules, type ModelInfo } from '../model/providers/types'
import { unstoredOutputMessage, unusableModelMessage } from '../model/providers/unusableModel'
import type { SettingsSnapshot } from '../model/state'
import { mediaInputRules, mediaRequestProblem } from '../model/streams/mediaRequest'
import { mediaRequestInput } from '../model/streams/messages'
import type { RequestMessages } from '../model/streams/types'
import { systemPromptErrorText, systemPromptProblem, systemPromptTemplate } from '../model/systemPrompt'
import { moneyRefusal, warnImagesNotSent } from './stream'

// Tells the user that the request of the tab goes with `count` fewer images
// than the message has, because the model `reason` (e.g. "does not read
// images").
function warnImagesLeftOut(tabId: string, modelName: string, reason: string, count: number): void {
  warnImagesNotSent(tabId, count, `${modelName} ${reason}, so ${imagesText(count)} ${count === 1 ? 'was' : 'were'} left out of the request.`)
}

// Tells the user that the request of the tab goes without the clips of
// `leftOut`, the count of each kind that the message holds or names and the
// model `modelName` does not take; `sent` is the count of each kind that
// goes. A model with no clip rules takes no clip at all.
function warnClipsLeftOut(tabId: string, modelName: string, takesClips: boolean, sent: Record<MediaTagKind, number>, leftOut: Record<MediaTagKind, number>): void {
  const count = leftOut.audio + leftOut.video
  if (count === 0) return
  const kinds = (['audio', 'video'] as const).filter((kind) => leftOut[kind] > 0)
  const takes = takesClips
    ? kinds.map((kind) => (sent[kind] === 0 ? `takes no ${kind} clip` : `takes only ${clipsText(sent[kind], kind)}`)).join(' and ')
    : 'takes no clip'
  sbp('dez.ui/toast', 'app-global', {
    variant: 'warning',
    title: count === 1 ? 'Clip not sent' : 'Clips not sent',
    message: `${modelName} ${takes}, so ${count === 1 ? '1 clip was' : `${count} clips were`} left out of the request.`,
    duration: 8000,
    tabId,
  })
}

// The tabs whose submit waits for the facts of its model, its price and
// its docs (`dez.controller/submitTab`). Nothing shows during the wait, so
// the user can press Submit again: that second submit sends nothing.
const tabsLoadingModelFacts = new Set<string>()

export default sbp('sbp/selectors/register', {
  // Each toast of a send belongs to its tab (`ToastData.tabId`).
  async 'dez.controller/submitTab' (tabId: string): Promise<void> {
    if (!sbp('dez.model/tab', tabId)) return

    const model = sbp('dez.model/activeModelForTab', tabId)
    if (!model) {
      console.error('Cannot send: no model selected')
      sbp('dez.ui/toast', 'app-global', { variant: 'error', title: 'Cannot send', message: 'No model is selected. Choose a model in the bottom bar, and send again.', tabId })
      return
    }

    // The price and the context window of a model whose provider tells
    // them in a price request (`dez.controller/modelCache/loadPrice`): the
    // money checks and the compaction checks of the reply read them. The
    // doc facts of a media model (`dez.controller/modelCache/loadDocs`):
    // its rows and its prompt limit, which the checks below and the media
    // request read. A reply starts only here (a reply that Dez resumes
    // after a quit sends no new request), so these loads are the reply's
    // too. Before the reads of the tab, so that the request holds the text
    // that the tab has after the wait.
    if (tabsLoadingModelFacts.has(tabId)) return
    tabsLoadingModelFacts.add(tabId)
    try {
      await Promise.all([
        sbp('dez.controller/modelCache/loadPrice', model),
        sbp('dez.controller/modelCache/loadDocs', model),
      ])
    } finally {
      tabsLoadingModelFacts.delete(tabId)
    }
    const tab = sbp('dez.model/tab', tabId)
    if (!tab) return

    // The messages, the stamp and the request use the same model read.
    let request = sbp('dez.model/streamMessagesForTab', tabId, model) as RequestMessages
    if (request.messages.length === 0) return

    // A model that the cache does not have has no request kind, so it gets
    // a chat request, as before models had one. A refusal changes nothing,
    // so it comes before the end of a running reply's output.
    const cachedModel: Pick<ModelInfo, 'outputs' | 'request' | 'text' | 'images' | 'clips' | 'parameters' | 'unstoredOutput' | 'learnedImageLimit' | 'price'> = sbp('dez.model/modelCache/model', model.providerId, model.modelId) ?? {}
    const kind = effectiveRequest(cachedModel)
    let message: string | null = null
    // How many images and clips of the message a media request takes and
    // leaves out.
    let mediaImages = { sent: 0, leftOut: 0 }
    let mediaClips = { sent: { audio: 0, video: 0 }, leftOut: { audio: 0, video: 0 } }
    // The text, image, and clip rules of a media request, for the user's
    // parameter values, which the request reads at its start too
    // (`generateMedia`).
    let inputRules: ClipInputRules = {}
    if (kind === 'none') {
      message = unusableModelMessage(model.modelName, cachedModel)
    } else if (cachedModel.unstoredOutput !== undefined) {
      // The provider would bill an image that Dez then cannot store.
      message = unstoredOutputMessage(model.modelName, cachedModel.unstoredOutput)
    } else if (kind !== 'chat') {
      const chosen = (sbp('dez.model/settings/snapshot') as SettingsSnapshot).modelParameters[modelRefKey(model)]
      inputRules = mediaInputRules(cachedModel, chosen)
      // An input that the model is known not to take, or a required
      // parameter with no value, gets no request (`mediaRequestProblem`,
      // `missingValueProblem`, the checks that the `model_invoke` tool
      // shares): each check costs nothing, and it tells the user what to
      // change. The end of a running reply's output changes no user
      // message and adds no image or clip, so the input that this checks is
      // the input of the request.
      const input = mediaRequestInput(kind, request.newestUserMessage, tab.sections, inputRules)
      message = mediaRequestProblem(model.modelName, kind, cachedModel, inputRules.images, input)
        ?? missingValueProblem(model.modelName, cachedModel.parameters ?? [], chosen, 'user')
      mediaImages = { sent: input.images.length, leftOut: input.imagesLeftOut }
      const sentClips = { audio: 0, video: 0 }
      for (const clip of input.clips) sentClips[clip.kind]++
      mediaClips = { sent: sentClips, leftOut: input.clipsLeftOut }
    } else if (requestParts(tab).dezSystemPrompt) {
      // A chat request sends the system prompt (`dez.stream/start`), whose
      // template the user can edit. A template with a problem would fail
      // the request after the new agent section exists. An incognito tab
      // sends no template, so it needs no check.
      const { systemPrompt } = sbp('dez.model/settings/snapshot') as SettingsSnapshot
      const problem = systemPromptProblem(systemPromptTemplate(systemPrompt))
      if (problem !== null) message = systemPromptErrorText(problem)
    }
    // The money limit of the tab; `dez.stream/start` checks each request
    // of the reply again. The quote of a media request is known only right
    // before it goes (`generateMedia`), so here the request counts as free:
    // this refuses it only when the tab spent its limit.
    message ??= moneyRefusal(tabId, kind === 'chat' ? chatRequestPrice(cachedModel.price) : { kind: 'quote', usd: 0 }, 'user')
    if (message !== null) {
      console.error(`Cannot send: ${message}`)
      sbp('dez.ui/toast', 'app-global', { variant: 'error', title: 'Cannot send', message, tabId })
      return
    }

    // A reply that still streams in the tab ends its output here, before the
    // new agent section exists (`dez.stream/endOutput`). The request must
    // send what the tab then stores, else the next request changes these
    // bytes (prompt cache, replay prefix hashes).
    if (sbp('dez.stream/endOutput', tabId)) {
      request = sbp('dez.model/streamMessagesForTab', tabId, model) as RequestMessages
    }
    const { messages, newestUserMessage, imagesLeftOut, imagesOverLimit, sendTools } = request

    const agentSection = sbp('dez.model/tabs/startReply', tabId, model)
    if (!agentSection) return

    // The request still goes. A message whose images do not go as image
    // parts has none for a media request to take, so at most one of these
    // shows. A media model that needs one image still gets the newest image
    // reference of the tab (`mediaRequestInput`), which can be an image of
    // this message.
    if (imagesLeftOut > 0 && mediaImages.sent > 0) {
      sbp('dez.ui/toast', 'app-global', {
        variant: 'warning',
        title: 'Only the newest image sent',
        message: `${model.modelName} does not read images, so only the newest image of the conversation went with the request.`,
        duration: 8000,
        tabId,
      })
    } else if (imagesLeftOut > 0) {
      // With only the text of each image reference.
      warnImagesLeftOut(tabId, model.modelName, 'does not read images', imagesLeftOut)
    } else if (mediaImages.leftOut > 0) {
      const takes = mediaImages.sent === 0 ? 'takes no image' : `takes only ${imagesText(mediaImages.sent)}`
      warnImagesLeftOut(tabId, model.modelName, takes, mediaImages.leftOut)
    }
    warnClipsLeftOut(tabId, model.modelName, cachedModel.clips !== undefined, mediaClips.sent, mediaClips.leftOut)

    const outputs = effectiveOutputs(cachedModel)
    await sbp('dez.stream/start', {
      tabId,
      conversationId: tab.conversationId,
      sectionId: agentSection.id,
      model,
      request: kind,
      messages,
      imagesOverLimit,
      newestUserMessage,
      sendTools,
      incognito: tab.incognito === true,
      imageOutput: outputs.includes('image'),
      audioOutput: outputs.includes('audio'),
      inputRules,
    })
  },

})
