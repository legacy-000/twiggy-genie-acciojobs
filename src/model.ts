import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { wrapLanguageModel, type LanguageModel } from 'ai'

type Model = Extract<Parameters<typeof wrapLanguageModel>[0]['model'], { specificationVersion: 'v4' }>

/** Gemini by default, with a second Gemini model as backup, then NVIDIA if it has a key. Any OpenAI-compatible service works by setting GENIE_BASE_URL, GENIE_API_KEY and GENIE_MODEL. */
export function modelFromEnv(env = process.env): LanguageModel | undefined {
  if (env.GENIE_BASE_URL && env.GENIE_MODEL) return createOpenAICompatible({ name: 'genie', baseURL: env.GENIE_BASE_URL, apiKey: env.GENIE_API_KEY }).chatModel(env.GENIE_MODEL)
  if (!env.GEMINI_API_KEY) return
  const gemini = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY })
  const backup = env.GENIE_BACKUP_MODEL || 'gemini-3.5-flash-lite'
  const main = gemini(env.GENIE_MODEL || 'gemini-3.1-flash-lite')
  const both = backup === 'none' ? main : withBackup(main, gemini(backup))
  if (!env.NVIDIA_API_KEY) return both
  const nvidia = createOpenAICompatible({ name: 'nvidia', baseURL: 'https://integrate.api.nvidia.com/v1', apiKey: env.NVIDIA_API_KEY }).chatModel(env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b')
  // Different company, different daily limit. Asked when both Gemini models refuse, or neither has answered in 9 seconds
  return withBackup(both, nvidia, { hedgeMs: 9_000, startMs: 20_000 })
}

/**
 * How long to leave a model alone, read from its own refusal. This beats counting calls ourselves: a count is lost on
 * restart, and misses calls made elsewhere with the same key. A used-up day is tried again hourly, as one refusal takes a fraction of a second.
 */
export function restFor(error: any, usual: number): number {
  const said = `${error?.message} ${error?.responseBody ?? ''}`
  if (/per ?day/i.test(said)) return 3_600_000
  const wait = /retry in (?:(\d+)m)?([\d.]+)s/i.exec(said)
  return wait ? Math.min(3_600_000, Math.max(usual, (Number(wait[1] ?? 0) * 60 + Number(wait[2])) * 1000)) : usual
}

/**
 * When one model refuses, or has not started answering after a few seconds, the other is asked as well and the first to answer is used.
 * After the main model loses, the backup goes first: for a minute, or longer if the main one said its limit is used up.
 * This is safe: it happens before any text is shown or tool is called for this step, and the slower answer is thrown away.
 */
export function withBackup(main: Model, backup: Model, { hedgeMs = 4_000, startMs = 12_000, restMs = 60_000 } = {}): Model {
  let restUntil = 0
  return wrapLanguageModel({
    model: main,
    middleware: {
      wrapStream: async ({ params }) => {
        const cancel = new Map<Model, AbortController>()
        const start = async (model: Model) => {
          const stop = new AbortController(), timer = setTimeout(() => stop.abort(new Error(`${model.modelId} did not answer in time`)), startMs)
          cancel.set(model, stop)
          // Raced as well as aborted, in case a provider ignores the signal
          const gaveUp = new Promise<never>((_, no) => stop.signal.addEventListener('abort', () => no(stop.signal.reason)))
          const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, stop.signal]) : stop.signal
          try { return { model, result: await Promise.race([model.doStream({ ...params, abortSignal: signal }), gaveUp]) } } finally { clearTimeout(timer) }
        }
        const [first, second] = Date.now() < restUntil ? [backup, main] : [main, backup]
        const one = start(first)
        let wake: NodeJS.Timeout
        // The second starts when the first fails or is slow, and never if the first has answered or the user has gone
        const two = Promise.race([one.then(() => 'answered', () => 'failed'), new Promise(ok => { wake = setTimeout(ok, hedgeMs, 'slow') })]).then(why => {
          clearTimeout(wake)
          return why === 'answered' || params.abortSignal?.aborted ? one : start(second)
        })
        let refusal: unknown
        one.catch(e => { refusal = e })
        // If both failed, pass on the one that will be back sooner, so an outer backup does not stay away too long
        const { model, result } = await Promise.any([one, two]).catch((e: AggregateError) => { throw e.errors.toSorted((a, b) => restFor(a, restMs) - restFor(b, restMs))[0] })
        for (const [m, c] of cancel) if (m !== model) c.abort(new Error('Another model answered first'))
        if (model !== first) {
          restUntil = first === main ? Date.now() + restFor(refusal, restMs) : 0
          console.warn(`genie: ${first.modelId} was slow or failed, ${model.modelId} answered first`)
        }
        if (model === main) return result
        // The wrapper goes by the main model's name, so say who really answered
        return { ...result, stream: result.stream.pipeThrough(new TransformStream({
          transform(part, out) {
            if (part.type === 'finish') out.enqueue({ type: 'response-metadata', modelId: model.modelId })
            out.enqueue(part)
          },
        })) }
      },
    },
  })
}
