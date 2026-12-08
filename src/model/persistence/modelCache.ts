import * as z from 'zod'
import { MODEL_OUTPUT_IDS } from '../modelOutputs'
import { CLIP_USES, type ClipKindRules, type InputClipRules, type InputField } from '../providers/clipInputs'
import type { InputImageRules } from '../providers/clipImages'
import { isValidProviderId } from '../providers/config'
import { imageSizeRules, positiveLimit } from '../providers/imageSize'
import { isRecord, RELEASED_DATE } from '../providers/modelParsing'
import { cappedModelDocs } from '../providers/modelDocs'
import { SINGLE_PRICE_UNITS } from '../providers/modelPrices'
import { MEDIA_KINDS, MODEL_REQUESTS, type ProviderId } from '../providers/types'
import type { CachedProvider, ModelCache } from './types'

export const MODEL_CACHE_VERSION = 1

const optionValueSchema = z.union([z.string(), z.number()])

// A ModelParameter (src/model/providers/modelParameters.ts): a list of
// options, a range, or a switch. The switch has only the fields that all
// three have, so it is strict and comes last: an options or range entry
// with a bad field must not read as a switch. A list with no option is
// valid only with `custom` (the parameter then takes a text), and its
// labels, when it has them, are one for each option.
const parameterBaseShape = {
  name: z.string(),
  label: z.string(),
  help: z.string().min(1).optional(),
  shownWhen: z.object({ name: z.string(), values: z.array(z.union([optionValueSchema, z.boolean()])).min(1) }).optional(),
  required: z.literal(true).optional(),
}
const textFactsSchema = z.object({ maxLength: z.number().int().positive().optional(), lines: z.literal(true).optional(), placeholder: z.string().min(1).optional() })
const modelParameterSchema = z.union([
  z.object({ ...parameterBaseShape, options: z.array(optionValueSchema), optionLabels: z.array(z.string()).optional(), default: optionValueSchema.optional(), custom: z.literal(true).optional(), text: textFactsSchema.optional() })
    .refine((parameter) => (parameter.options.length > 0 || parameter.custom === true)
      && (parameter.optionLabels === undefined || parameter.optionLabels.length === parameter.options.length)),
  z.object({ ...parameterBaseShape, min: z.number(), max: z.number(), step: z.number().positive().optional(), anyNumber: z.literal(true).optional(), default: z.number().optional() }),
  z.strictObject({ ...parameterBaseShape, default: z.boolean().optional() }),
])

const textLengthSchema = z.number().int().nonnegative()

// ClipTextRules (src/model/providers/clipText.ts).
const clipTextRulesSchema = z.object({
  minPromptLength: textLengthSchema.optional(),
  maxPromptLength: textLengthSchema.optional(),
  lyrics: z.object({ required: z.boolean(), maxLength: textLengthSchema.optional(), note: z.string().min(1).optional() }).optional(),
})

// ModelDocs (src/model/providers/modelDocs.ts), within its caps
// (`cappedModelDocs`): the facts are text of the provider's web site.
const docFieldBaseShape = { name: z.string().min(1), help: z.string().min(1).optional() }
const modelDocsSchema = z.object({
  fields: z.array(z.discriminatedUnion('type', [
    z.object({ ...docFieldBaseShape, type: z.literal('string'), default: z.string().optional(), values: z.array(z.string()).optional() }),
    z.object({ ...docFieldBaseShape, type: z.enum(['integer', 'number']), default: z.number().optional(), values: z.array(z.number()).optional(), range: z.object({ min: z.number(), max: z.number() }).optional() }),
    z.object({ ...docFieldBaseShape, type: z.literal('boolean'), default: z.boolean().optional() }),
  ])),
  maxPromptLength: textLengthSchema.optional(),
}).transform(cappedModelDocs)

// A prompt name of the n-th image or clip: a text with `{n}` for the
// number. Undefined for any other value.
function promptNameWithNumber(value: unknown): string | undefined {
  return typeof value === 'string' && value.includes('{n}') ? value : undefined
}

// The request fields of the images or the clips of a kind (`InputField`,
// src/model/providers/clipInputs.ts). Strict: wrong fields would send each
// file in a field that the model does not read, so a bad list (also one
// with a list field before its end) drops the rules that hold it (with
// them the model, or the clip kind), and the next model check gives them
// again.
const inputFieldsSchema = z.array(z.strictObject({
  name: z.string().min(1),
  dataName: z.string().min(1).optional(),
  list: z.literal(true).optional(),
  frame: z.enum(['first', 'last']).optional(),
})).min(1).refine((fields) => fields.every((field, index) => !field.list || index === fields.length - 1))

// InputImageRules (src/model/providers/clipImages.ts). A bad size rule is
// dropped alone (`imageSizeRules`), and the model stays: its images then
// go as they are, and the provider checks them. So is a bad byte limit. A
// fewest count above the most count is no rule, so it is dropped too. So
// is a prompt name with no `{n}` (the images then keep their ids in the
// prompt), and a bad `whenParameter` (the model's own rules then apply).
const ownImageRulesShape = { maxImages: z.number().int().positive(), minImages: z.unknown(), size: z.unknown(), maxBytes: z.unknown(), references: z.unknown(), fields: inputFieldsSchema.optional() }

function ownImageRules({ maxImages, minImages, size, maxBytes, references, fields }: { maxImages: number, minImages?: unknown, size?: unknown, maxBytes?: unknown, references?: unknown, fields?: InputField[] }): Omit<InputImageRules, 'whenParameter'> {
  const sizeRules = isRecord(size) ? imageSizeRules(size) : undefined
  const fewest = positiveLimit(minImages, true)
  const most = positiveLimit(maxBytes, true)
  const promptName = isRecord(references) ? promptNameWithNumber(references.promptName) : undefined
  return {
    maxImages,
    ...(fewest !== undefined && fewest <= maxImages && { minImages: fewest }),
    ...(sizeRules && { size: sizeRules }),
    ...(most !== undefined && { maxBytes: most }),
    ...(isRecord(references) && { references: promptName === undefined ? {} : { promptName } }),
    ...(fields && { fields }),
  }
}

const whenParameterSchema = z.object({ name: z.string().min(1), value: optionValueSchema, rules: z.object(ownImageRulesShape).transform(ownImageRules) })

const inputImageRulesSchema = z.object({ ...ownImageRulesShape, whenParameter: z.unknown() })
  .transform(({ whenParameter, ...own }): InputImageRules => {
    const other = whenParameterSchema.safeParse(whenParameter)
    return { ...ownImageRules(own), ...(other.success && { whenParameter: other.data }) }
  })

// ClipKindRules (src/model/providers/clipInputs.ts). A bad rule is dropped
// alone, and the kind stays with its use: the provider then checks what
// Dez does not. A least length above the most length is no rule, so it is
// dropped too, and so is a least count above the most count, and a prompt
// name with no `{n}` (the clips then keep their ids in the prompt). A kind
// with no known use, or with bad fields (`inputFieldsSchema`), is dropped.
const clipKindRulesSchema = z.object({
  use: z.enum(CLIP_USES),
  maxClips: z.unknown(),
  minClips: z.unknown(),
  minSeconds: z.unknown(),
  maxSeconds: z.unknown(),
  maxTotalSeconds: z.unknown(),
  maxBytes: z.unknown(),
  types: z.unknown(),
  promptName: z.unknown(),
  urlOnly: z.unknown(),
  takesLinks: z.unknown(),
  fields: inputFieldsSchema.optional(),
}).transform((rules): ClipKindRules => {
  const maxClips = positiveLimit(rules.maxClips, true)
  const minClips = positiveLimit(rules.minClips, true)
  const maxSeconds = positiveLimit(rules.maxSeconds, false)
  const minSeconds = positiveLimit(rules.minSeconds, false)
  const maxTotalSeconds = positiveLimit(rules.maxTotalSeconds, false)
  const maxBytes = positiveLimit(rules.maxBytes, true)
  const types = Array.isArray(rules.types) && rules.types.length > 0 && rules.types.every((type) => typeof type === 'string' && type !== '') ? rules.types as string[] : undefined
  const promptName = promptNameWithNumber(rules.promptName)
  return {
    use: rules.use,
    ...(maxClips !== undefined && { maxClips }),
    ...(minClips !== undefined && (maxClips === undefined || minClips <= maxClips) && { minClips }),
    ...(minSeconds !== undefined && (maxSeconds === undefined || minSeconds <= maxSeconds) && { minSeconds }),
    ...(maxSeconds !== undefined && { maxSeconds }),
    ...(maxTotalSeconds !== undefined && { maxTotalSeconds }),
    ...(maxBytes !== undefined && { maxBytes }),
    ...(types && { types }),
    ...(promptName !== undefined && { promptName }),
    ...(rules.urlOnly === true && { urlOnly: true }),
    ...(rules.takesLinks === true && { takesLinks: true }),
    ...(rules.fields && { fields: rules.fields }),
  }
})

// InputClipRules. A bad kind is dropped alone, and the other stays; the
// rule of the audio clips goes with them. With no kind left, the model has
// no clip rules (as from `MediaFormat.clipRules`): it takes no clip.
const inputClipRulesSchema = z.object({ audio: z.unknown(), video: z.unknown(), audioNeedsVisual: z.unknown() })
  .transform(({ audio, video, audioNeedsVisual }): InputClipRules | undefined => {
    const audioRules = clipKindRulesSchema.safeParse(audio)
    const videoRules = clipKindRulesSchema.safeParse(video)
    if (!audioRules.success && !videoRules.success) return undefined
    return {
      ...(audioRules.success && { audio: audioRules.data }),
      ...(videoRules.success && { video: videoRules.data }),
      ...(audioRules.success && audioNeedsVisual === true && { audioNeedsVisual: true }),
    }
  })

const priceNumberSchema = z.number().nonnegative()
const priceNoteSchema = z.string().min(1).optional()

// ModelPrice (src/model/providers/modelPrices.ts).
const modelPriceSchema = z.union([
  z.object({ unit: z.literal('token'), input: priceNumberSchema, output: priceNumberSchema, cachedInput: priceNumberSchema.optional(), cacheWrite: priceNumberSchema.optional(), note: priceNoteSchema }),
  z.object({ unit: z.enum(SINGLE_PRICE_UNITS), usd: priceNumberSchema, note: priceNoteSchema }),
])

// A count of a model (`ModelInfo.contextWindow`, `ModelInfo.imageLimit`,
// `ModelInfo.messageImageLimit`).
const modelCountSchema = z.number().int().positive().optional().catch(undefined)

// The transform drops the `clips` key of a model whose clip rules have no
// kind left, and a `released`, `learnedImageLimit`, `price`,
// `priceLoadedAt`, `contextWindow`, `imageLimit`, `messageImageLimit`,
// `docsLoadedAt`, or `mediaList` key whose value was bad, which Zod would
// keep with an undefined value. Bad `docs` drop `docsLoadedAt` too, so that
// Dez reads the docs again: a time with no docs tells that no page names
// the model.
const modelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string().refine(isValidProviderId, 'invalid provider id'),
  // Optional with no version bump: a cache written before a field existed
  // reads it as "unknown" until the next model check.
  readableName: z.string().min(1).optional(),
  // A bad value drops only the date: the next model check reads it again.
  released: z.string().regex(RELEASED_DATE).optional().catch(undefined),
  imageInput: z.boolean().optional(),
  audioInput: z.boolean().optional(),
  videoInput: z.boolean().optional(),
  toolCalling: z.boolean().optional(),
  thinking: z.boolean().optional(),
  cacheMarks: z.boolean().optional(),
  unsupportedSettings: z.array(z.string()).min(1).optional(),
  outputs: z.array(z.enum(MODEL_OUTPUT_IDS)).optional(),
  request: z.enum(MODEL_REQUESTS).optional(),
  parameters: z.array(modelParameterSchema).min(1).optional(),
  text: clipTextRulesSchema.optional(),
  images: inputImageRulesSchema.optional(),
  clips: inputClipRulesSchema.optional(),
  unstoredOutput: z.string().min(1).optional(),
  // A bad value drops only the limit, and the model stays: the next
  // refusal of the provider (it costs nothing) teaches it again.
  learnedImageLimit: z.object({ maxImages: z.number().int().positive(), entry: z.string().min(1) }).optional().catch(undefined),
  // A bad value drops only the price: the next model check reads it again.
  price: modelPriceSchema.optional().catch(undefined),
  // A bad value drops only the time: Dez asks for the price again.
  priceLoadedAt: z.number().nonnegative().optional().catch(undefined),
  // A bad value drops only the number: the next model check reads it again.
  contextWindow: modelCountSchema,
  imageLimit: modelCountSchema,
  messageImageLimit: modelCountSchema,
  // Checked in the transform, as a bad value also drops `docsLoadedAt`.
  docs: z.unknown(),
  docsLoadedAt: z.number().nonnegative().optional().catch(undefined),
  // A bad value drops only the mark: the next model check that loads the
  // list of the model gives it again.
  mediaList: z.number().int().nonnegative().optional().catch(undefined),
}).transform(({ released, clips, learnedImageLimit, price, priceLoadedAt, contextWindow, imageLimit, messageImageLimit, docs, docsLoadedAt, mediaList, ...model }) => {
  const readDocs = docs === undefined ? undefined : modelDocsSchema.safeParse(docs)
  return {
    ...model,
    ...(released && { released }),
    ...(clips && { clips }),
    ...(learnedImageLimit && { learnedImageLimit }),
    ...(price && { price }),
    ...(priceLoadedAt !== undefined && { priceLoadedAt }),
    ...(contextWindow && { contextWindow }),
    ...(imageLimit && { imageLimit }),
    ...(messageImageLimit && { messageImageLimit }),
    ...(readDocs?.success && { docs: readDocs.data }),
    ...(docsLoadedAt !== undefined && readDocs?.success !== false && { docsLoadedAt }),
    ...(mediaList !== undefined && { mediaList }),
  }
})

// Individually drop invalid models (e.g. a bad provider id) instead of failing
// the whole provider entry, so one bad model doesn't discard the rest.
const modelsSchema = z.array(modelInfoSchema.nullable().catch(() => null))
  .catch(() => [])
  .transform((models) => models.filter((model): model is z.infer<typeof modelInfoSchema> => model !== null))

const cachedProviderSchema = z.object({
  models: modelsSchema,
  working: z.boolean().catch(true),
  updatedAt: z.number().catch(0),
  lastCheckedAt: z.number().catch(0),
})

// PriceQuote (src/model/providers/modelPrices.ts). A bad quote is dropped
// alone: the next quote of its request costs nothing.
const priceQuoteSchema = z.object({
  providerId: z.string().refine(isValidProviderId, 'invalid provider id'),
  modelId: z.string(),
  kind: z.enum(MEDIA_KINDS),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  usd: priceNumberSchema,
  note: priceNoteSchema,
  at: z.number(),
})

const quotesSchema = z.array(priceQuoteSchema.nullable().catch(() => null))
  .catch(() => [])
  .transform((quotes) => quotes.filter((quote): quote is z.infer<typeof priceQuoteSchema> => quote !== null))

export function emptyModelCache(): ModelCache {
  return { providers: {}, version: MODEL_CACHE_VERSION }
}

// Parse a persisted model cache, tolerating malformed/missing JSON by returning
// an empty cache. Keys that are not valid provider ids (or entries that fail
// validation) are dropped so a stale/forward-version file can't break startup.
// An entry of a provider that no longer exists is kept but never shown: the
// picker lists only configured providers.
export function parseModelCacheJson(content: string): ModelCache {
  try {
    const parsed = JSON.parse(content) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return emptyModelCache()
    }
    const rawProviders = (parsed as Record<string, unknown>).providers
    const providers: Partial<Record<ProviderId, CachedProvider>> = {}
    if (typeof rawProviders === 'object' && rawProviders !== null && !Array.isArray(rawProviders)) {
      for (const [key, value] of Object.entries(rawProviders)) {
        if (!isValidProviderId(key)) continue
        const result = cachedProviderSchema.safeParse(value)
        if (result.success) providers[key] = result.data
      }
    }
    const quotes = quotesSchema.parse((parsed as Record<string, unknown>).quotes)
    return { providers, ...(quotes.length > 0 && { quotes }), version: MODEL_CACHE_VERSION }
  } catch {
    return emptyModelCache()
  }
}

export function serializeModelCacheJson(cache: ModelCache): string {
  return JSON.stringify(cache, null, 2)
}
