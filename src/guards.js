/**
 * Loop detection — catches repeated tool calls and stuck states.
 */
export function createLoopDetector({ window = 10, threshold = 3 } = {}) {
  const history = [];

  function normalize(args) {
    if (!args || typeof args !== 'object') return '';
    // Sort keys for stable comparison
    return JSON.stringify(Object.keys(args).sort().reduce((acc, k) => {
      acc[k] = typeof args[k] === 'string' ? args[k].toLowerCase().trim() : args[k];
      return acc;
    }, {}));
  }

  function check({ name, args }) {
    const key = `${name}:${normalize(args)}`;
    history.push(key);

    // Trim to window
    while (history.length > window * 3) {
      history.shift();
    }

    // Count occurrences in the sliding window
    const recent = history.slice(-window);
    const count = recent.filter(k => k === key).length;

    // Exact duplicate in window
    const isDuplicate = count > 1;

    // Stuck: same call repeated >= threshold times in window
    const isStuck = count >= threshold;

    return { isDuplicate, isStuck, count, key };
  }

  function reset() {
    history.length = 0;
  }

  return { check, reset };
}

/**
 * Token budget — hard limit on token consumption.
 */
export function createTokenBudget({ limit = 100_000 } = {}) {
  let consumed = 0;

  function consume(tokens) {
    consumed += tokens;
  }

  function remaining() {
    return Math.max(0, limit - consumed);
  }

  function isExhausted() {
    return consumed >= limit;
  }

  function getUsage() {
    return {
      consumed,
      limit,
      remaining: remaining(),
      percentage: limit > 0 ? ((consumed / limit) * 100).toFixed(2) + '%' : '0%',
    };
  }

  function reset() {
    consumed = 0;
  }

  return { consume, remaining, isExhausted, getUsage, reset };
}

/**
 * Step limiter — caps the number of agent reasoning steps.
 */
export function createStepLimiter(maxSteps = 30) {
  let steps = 0;

  function advance() {
    steps++;
  }

  function isReached() {
    return steps >= maxSteps;
  }

  function current() {
    return steps;
  }

  function reset() {
    steps = 0;
  }

  return { advance, isReached, current, reset };
}
