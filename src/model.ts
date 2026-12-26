import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { wrapLanguageModel, type LanguageModel } from 'ai'

type Model = Extract<Parameters<typeof wrapLanguageModel>[0]['model'], { specificationVersion: 'v4' }>

/** Gemini by default, with a second Gemini model as backup. Any OpenAI-compatible service works by setting GENIE_BASE_URL, GENIE_API_KEY and GENIE_MODEL. */
export function modelFromEnv(env = process.env): LanguageModel | undefined {
  if (env.GENIE_BASE_URL && env.GENIE_MODEL) return createOpenAICompatible({ name: 'genie', baseURL: env.GENIE_BASE_URL, apiKey: env.GENIE_API_KEY }).chatModel(env.GENIE_MODEL)
  if (!env.GEMINI_API_KEY) return
  const gemini = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY })
  const backup = env.GENIE_BACKUP_MODEL || 'gemini-3.5-flash-lite'
  const main = gemini(env.GENIE_MODEL || 'gemini-3.1-flash-lite')
  return backup === 'none' ? main : withBackup(main, gemini(backup))
}

/**
 * Uses the backup when the main model refuses or has not started answering in time, and then leaves the main one alone for a while.
 * Switching is safe at this point: no text was shown and no tool was called for this step.
 */
export function withBackup(main: Model, backup: Model, startMs = 12_000, restMs = 60_000): Model {
  let restUntil = 0
  return wrapLanguageModel({
    model: main,
    middleware: {
      wrapStream: async ({ params }) => {
        const start = async (model: Model) => {
          const late = new AbortController(), timer = setTimeout(() => late.abort(new Error(`${model.modelId} did not answer in time`)), startMs)
          // Raced as well as aborted, in case a provider ignores the signal
          const gaveUp = new Promise<never>((_, no) => late.signal.addEventListener('abort', () => no(late.signal.reason)))
          try {
            return await Promise.race([model.doStream({ ...params, abortSignal: params.abortSignal ? AbortSignal.any([params.abortSignal, late.signal]) : late.signal }), gaveUp])
          } finally { clearTimeout(timer) }
        }
        if (Date.now() >= restUntil) {
          try { return await start(main) } catch (e: any) {
            if (params.abortSignal?.aborted) throw e
            restUntil = Date.now() + restMs
            console.warn(`genie: ${main.modelId} failed (${e?.statusCode ?? e?.message}), using ${backup.modelId}`)
          }
        }
        // The wrapper goes by the main model's name, so say who really answered
        const { stream, ...rest } = await start(backup)
        return { ...rest, stream: stream.pipeThrough(new TransformStream({
          transform(part, out) {
            if (part.type === 'finish') out.enqueue({ type: 'response-metadata', modelId: backup.modelId })
            out.enqueue(part)
          },
        })) }
      },
    },
  })
}
