import type { H3Event } from 'h3'
import type { ZodType } from 'zod'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { generations } from '@piston/db'
import type {
  Generation,
  GenerationEvent,
  GenerationInputRefs,
  GenerationKind,
  GenerationOutputs,
} from '@piston/shared'

/** Everything needed to run one Claude generation and store its result. */
export interface GenerationSpec<K extends GenerationKind> {
  kind: K
  userId: string
  /** System prompt from @piston/prompts. Identical across calls, so it is cached. */
  system: string
  /**
   * The document the request is about, wrapped in its tags: the resume in
   * <cv>, or for the CV builder the CV document or the interview answers.
   * Identical across calls of a user, so it is cached.
   */
  resume: string
  /** The variable part of the request: offer, options, instruction. */
  request: string
  inputRefs: GenerationInputRefs
  /**
   * How to turn Claude's answer into the stored output:
   * - `schema`: structured output, JSON constrained by the API and validated
   *   as a whole;
   * - `format` + `fromJson`: structured output whose JSON is validated by
   *   `fromJson` instead, which may keep the valid parts of an answer (CV
   *   edit proposals drop an invalid operation rather than the proposal) and
   *   returns null when the answer is unusable;
   * - `fromText`: free text, post-processed.
   */
  output:
    | { schema: ZodType<GenerationOutputs[K]> }
    | { format: ZodType; fromJson: (value: unknown) => GenerationOutputs[K] | null }
    | { fromText: (text: string) => GenerationOutputs[K] }
}

const badFormat = () =>
  new UnusableAnswerError("La réponse de Claude n'a pas le format attendu. Réessaie.")

/**
 * Runs a generation and streams it to the browser as Server-Sent Events:
 * `delta` events while Claude writes, then a single `done` event with the
 * saved generation, or an `error` event with a French message.
 *
 * Usage in a route: `return streamGeneration(event, spec)`.
 */
export async function streamGeneration<K extends GenerationKind>(
  event: H3Event,
  spec: GenerationSpec<K>,
) {
  // Counted before Claude is called, so a call that is aborted or fails still
  // counts. Throws a French 429/503 when a limit is reached.
  const usageId = await reserveUsage(spec.userId, 'anthropic', spec.kind)

  const eventStream = createEventStream(event)
  const send = (payload: GenerationEvent) =>
    eventStream.push({ event: payload.type, data: JSON.stringify(payload) })

  const model = claudeModelFor(spec.kind)
  const { output: outputSpec } = spec
  // Sent as plain JSON Schema and validated below, not by the SDK: it would
  // throw on the partial JSON of a refused or cut answer, hiding the stop
  // reason and the real usage.
  const zodFormat =
    'schema' in outputSpec
      ? outputSpec.schema
      : 'format' in outputSpec
        ? outputSpec.format
        : undefined
  const format = zodFormat && {
    type: 'json_schema' as const,
    schema: betaZodOutputFormat(zodFormat).schema,
  }

  const startClaudeStream = () => {
    return useClaude().beta.messages.stream({
      model,
      // If the model declines for policy reasons, the API retries on its default
      // fallback model inside the same call instead of failing (not on Haiku).
      ...(supportsServerFallback(model) && {
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default' as const,
      }),
      ...lightThinking(model, 16000),
      output_config: {
        effort: 'low',
        ...(format && { format }),
      },
      // Cache breakpoints: the system prompt, then the resume. Only `request`
      // changes between two calls of the same user.
      system: [{ type: 'text', text: spec.system, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: spec.resume, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: spec.request },
          ],
        },
      ],
    })
  }

  const claudeStream = await (async () => {
    try {
      return startClaudeStream()
    } catch (error) {
      // Nothing was sent to Claude (e.g. no API key): release the reservation.
      await settleUsage(usageId, { status: 'failed', usage: NO_USAGE })
      throw error
    }
  })()

  // Stop paying for tokens nobody will read if the user leaves the page.
  eventStream.onClosed(() => claudeStream.abort())

  claudeStream.on('text', (text) => {
    void send({ type: 'delta', text })
  })

  let settled = false
  const run = async () => {
    try {
      const message = await claudeStream.finalMessage()
      // Settle right away with the real usage, before any validation can throw:
      // refused, truncated and unusable answers cost tokens too.
      await settleUsage(usageId, { status: 'done', usage: message.usage, model: message.model })
      settled = true

      if (message.stop_reason === 'refusal') {
        throw new UnusableAnswerError(
          'Claude a refusé de traiter cette demande. Reformule le texte et réessaie.',
        )
      }
      if (message.stop_reason === 'max_tokens') {
        throw new UnusableAnswerError(
          'La réponse de Claude a été coupée car trop longue. Réessaie.',
        )
      }

      // Newer than the SDK's types: the answer never matched the schema.
      if ((message.stop_reason as string) === 'schema_enforcement_failed') throw badFormat()

      const text = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
      let output: GenerationOutputs[K] | null
      if ('fromText' in outputSpec) {
        output = outputSpec.fromText(text)
      } else {
        let value: unknown = null
        try {
          value = JSON.parse(text)
        } catch {
          // Not JSON at all: reported below as an unusable answer.
        }
        output =
          'schema' in outputSpec
            ? (outputSpec.schema.safeParse(value).data ?? null)
            : outputSpec.fromJson(value)
      }
      if (!output) throw badFormat()

      const { usage } = message
      const [row] = await useDb()
        .insert(generations)
        .values({
          userId: spec.userId,
          kind: spec.kind,
          inputRefs: spec.inputRefs,
          output,
          // The model that actually answered, which differs if a fallback ran.
          model: message.model,
          // Cached tokens are billed differently but still count as input.
          inputTokens:
            usage.input_tokens +
            (usage.cache_creation_input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0),
          outputTokens: usage.output_tokens,
        })
        .returning()

      await send({ type: 'done', generation: toGeneration(row!) as Generation<GenerationKind> })
    } catch (error) {
      // Aborted or failed before settling: the reserved estimate stays, since
      // the tokens generated so far were billed. No-op if already settled
      // (an error after finalMessage must not overwrite the real usage).
      if (!settled)
        await settleUsage(usageId, { status: claudeStream.aborted ? 'aborted' : 'failed' })
      if (claudeStream.aborted) return
      const message =
        error instanceof UnusableAnswerError ? error.message : describeClaudeError(error)
      await send({ type: 'error', message })
    } finally {
      await eventStream.close()
    }
  }
  void run()

  return eventStream.send()
}
