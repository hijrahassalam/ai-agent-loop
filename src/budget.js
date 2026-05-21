/**
 * Pricing per 1M tokens (USD). Kept in sync with llm-cost-tracker.
 */
const PRICING = {
  xiaomi: {
    'mimo-v2.5':       { input: 0.10, output: 0.30 },
    'mimo-v2.5-pro':   { input: 0.60, output: 1.80 },
    'mimo-v2.5-flash': { input: 0.05, output: 0.15 },
  },
  deepseek: {
    'deepseek-chat':     { input: 0.14, output: 0.28 },
    'deepseek-reasoner': { input: 0.55, output: 2.19 },
  },
  openai: {
    'gpt-4o':      { input: 2.50, output: 10.00 },
    'gpt-4o-mini': { input: 0.15, output: 0.60 },
  },
  anthropic: {
    'claude-3-5-sonnet': { input: 3.00, output: 15.00 },
    'claude-3-5-haiku':  { input: 0.80, output: 4.00 },
  },
  generic: {
    'default': { input: 1.00, output: 3.00 },
  },
};

/**
 * Budget tracker — tracks token usage and cost.
 */
export function createBudgetTracker({ provider = 'generic', model = 'default', limit = 100_000, onExhausted = null } = {}) {
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let callCount = 0;

  function getRates() {
    const providerPricing = PRICING[provider] || PRICING.generic;
    return providerPricing[model] || providerPricing['default'] || PRICING.generic['default'];
  }

  function log({ inputTokens = 0, outputTokens = 0 }) {
    totalInputTokens += inputTokens;
    totalOutputTokens += outputTokens;
    callCount++;

    if (isExhausted() && onExhausted) {
      onExhausted(getSummary());
    }
  }

  function isExhausted() {
    return (totalInputTokens + totalOutputTokens) >= limit;
  }

  function getSummary() {
    const rates = getRates();
    const totalTokens = totalInputTokens + totalOutputTokens;
    const inputCost = (totalInputTokens / 1_000_000) * rates.input;
    const outputCost = (totalOutputTokens / 1_000_000) * rates.output;
    const totalCost = inputCost + outputCost;

    return {
      provider,
      model,
      totalTokens,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      limit,
      used: limit > 0 ? ((totalTokens / limit) * 100).toFixed(2) + '%' : '0%',
      remaining: Math.max(0, limit - totalTokens),
      estimatedCost: '$' + totalCost.toFixed(6),
      callCount,
    };
  }

  function reset() {
    totalInputTokens = 0;
    totalOutputTokens = 0;
    callCount = 0;
  }

  return {
    log,
    isExhausted,
    getSummary,
    reset,
    get totalTokens() { return totalInputTokens + totalOutputTokens; },
  };
}
