/** USD per million tokens. */
export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** What the app needs to know about a Claude model: its price and how it takes requests. */
export interface ClaudeModel {
  price: ModelPrice
  /**
   * The `thinking` value that turns thinking off. Each model has its own and
   * rejects the others'. Null when thinking cannot be turned off.
   */
  thinkingOff: { type: 'between_tools' | 'disabled' } | null
  /** Whether the server-side refusal fallback can be requested (an error otherwise). */
  serverFallback: boolean
}

/**
 * The models the app knows. Prices are Anthropic's public ones
 * (https://platform.claude.com/docs/en/about-claude/pricing), to update when
 * they change; they only feed the server's own budget guard, never a customer
 * invoice. To support a new model, add its entry here.
 */
export const CLAUDE_MODELS: Record<string, ClaudeModel> = {
  'claude-sonnet-5-6': {
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    thinkingOff: null,
    serverFallback: true,
  },
  'claude-sonnet-5-5': {
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    thinkingOff: { type: 'between_tools' },
    serverFallback: true,
  },
  'claude-opus-5-6': {
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    thinkingOff: null,
    serverFallback: true,
  },
  'claude-opus-5-5': {
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    thinkingOff: null,
    serverFallback: true,
  },
  'claude-haiku-5-5': {
    price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    thinkingOff: { type: 'disabled' },
    serverFallback: false,
  },
}

/** A known model, matching dated ids too (`claude-sonnet-5-6-20260101`), or undefined. */
export function claudeModelInfo(model: string | null | undefined): ClaudeModel | undefined {
  return model ? CLAUDE_MODELS[model.replace(/-\d{8}$/, '')] : undefined
}

/**
 * The most expensive known price. Used for models missing from the table
 * (a new model, a fallback model, a typo in CLAUDE_MODEL): over-estimating
 * is the safe direction for a spending cap.
 */
export const MOST_EXPENSIVE_PRICE: ModelPrice = Object.values(CLAUDE_MODELS)
  .map((model) => model.price)
  .reduce((max, price) => (price.output > max.output ? price : max))

/** Price of a model; an unknown one costs MOST_EXPENSIVE_PRICE. */
export function priceOf(model: string | null | undefined): ModelPrice {
  return claudeModelInfo(model)?.price ?? MOST_EXPENSIVE_PRICE
}
