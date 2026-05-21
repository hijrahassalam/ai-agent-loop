import { createLoopDetector, createTokenBudget, createStepLimiter } from './guards.js';
import { createBudgetTracker } from './budget.js';

/**
 * Create a guardrailed agent loop.
 *
 * @param {Object} config
 * @param {Object} config.provider - { baseUrl, apiKey, model }
 * @param {Object} config.guards - Guardrail settings
 * @param {Array}  config.tools - Tool definitions with handlers
 * @param {Function} config.onStep - Step callback
 * @param {Function} config.onGuard - Guard triggered callback
 * @param {Function} config.onToolCall - Tool call callback
 * @returns {Object} Agent loop instance
 */
export function createAgentLoop(config) {
  const {
    provider,
    guards: guardConfig = {},
    tools = [],
    onStep = null,
    onGuard = null,
    onToolCall = null,
  } = config;

  const guards = {
    maxSteps: guardConfig.maxSteps ?? 30,
    maxTokens: guardConfig.maxTokens ?? 100_000,
    maxToolCalls: guardConfig.maxToolCalls ?? 100,
    duplicateWindow: guardConfig.duplicateWindow ?? 10,
    stuckThreshold: guardConfig.stuckThreshold ?? 3,
    maxRetries: guardConfig.maxRetries ?? 3,
    timeoutMs: guardConfig.timeoutMs ?? 30_000,
  };

  // Build tool map
  const toolMap = new Map();
  for (const tool of tools) {
    toolMap.set(tool.name, tool);
  }

  // State
  const listeners = new Map();
  let lastStats = null;

  function emit(event, data) {
    const handlers = listeners.get(event);
    if (handlers) {
      for (const h of handlers) h(data);
    }
  }

  async function callProvider(messages, toolSchemas) {
    const body = {
      model: provider.model,
      messages,
      tools: toolSchemas.length > 0 ? toolSchemas : undefined,
      temperature: 0,
      max_tokens: 4096,
    };

    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(guards.timeoutMs),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Provider error ${res.status}: ${text}`);
    }

    return res.json();
  }

  function extractToolCalls(response) {
    const choice = response.choices?.[0];
    if (!choice) return [];
    const msg = choice.message;
    if (!msg?.tool_calls) return [];
    return msg.tool_calls.map(tc => ({
      id: tc.id,
      name: tc.function.name,
      args: JSON.parse(tc.function.arguments || '{}'),
    }));
  }

  function countTokens(response) {
    const usage = response.usage;
    if (!usage) return 0;
    return (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
  }

  async function executeTool(name, args) {
    const tool = toolMap.get(name);
    if (!tool) return { error: `Unknown tool: ${name}` };

    try {
      const result = await Promise.race([
        tool.handler(args),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Tool timeout')), guards.timeoutMs)
        ),
      ]);
      return { result };
    } catch (err) {
      return { error: err.message };
    }
  }

  function buildToolSchemas() {
    return tools.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.parameters || { type: 'object', properties: {} },
      },
    }));
  }

  async function run(goal) {
    const startTime = Date.now();
    const loopDetector = createLoopDetector({
      window: guards.duplicateWindow,
      threshold: guards.stuckThreshold,
    });
    const stepLimiter = createStepLimiter(guards.maxSteps);
    const budget = createBudgetTracker({
      provider: provider.baseUrl.includes('mimo') ? 'xiaomi' : 'generic',
      model: provider.model,
      limit: guards.maxTokens,
    });

    const toolSchemas = buildToolSchemas();
    const messages = [
      { role: 'system', content: 'You are a helpful assistant with access to tools. Complete the user\'s goal step by step. When done, respond with a final message (no tool calls).' },
      { role: 'user', content: goal },
    ];

    let step = 0;
    let totalToolCalls = 0;
    let degraded = false;
    let stopReason = null;
    let finalContent = '';
    const retryCountMap = new Map();

    while (true) {
      // Check step limit
      if (stepLimiter.isReached()) {
        degraded = true;
        stopReason = `Max steps reached (${guards.maxSteps})`;
        if (onGuard) onGuard({ guard: 'maxSteps', detail: stopReason });
        emit('guard_triggered', { guard: 'maxSteps', detail: stopReason });
        break;
      }

      // Check token budget
      if (budget.isExhausted()) {
        degraded = true;
        stopReason = `Token budget exhausted (${guards.maxTokens} tokens)`;
        if (onGuard) onGuard({ guard: 'maxTokens', detail: stopReason });
        emit('guard_triggered', { guard: 'maxTokens', detail: stopReason });
        break;
      }

      step++;
      stepLimiter.advance();

      let response;
      try {
        response = await callProvider(messages, toolSchemas);
      } catch (err) {
        emit('error', { error: err.message, step });
        degraded = true;
        stopReason = `Provider error: ${err.message}`;
        break;
      }

      const tokens = countTokens(response);
      budget.log({ inputTokens: tokens, outputTokens: 0 });

      emit('step', { step, tokensUsed: tokens, toolCalls: totalToolCalls });
      if (onStep) onStep({ step, tokensUsed: tokens, toolCalls: totalToolCalls });

      const toolCalls = extractToolCalls(response);

      // No tool calls = agent is done
      if (toolCalls.length === 0) {
        finalContent = response.choices?.[0]?.message?.content || '';
        break;
      }

      // Process tool calls
      const assistantMsg = response.choices[0].message;
      messages.push(assistantMsg);

      for (const call of toolCalls) {
        // Check tool call limit
        if (totalToolCalls >= guards.maxToolCalls) {
          degraded = true;
          stopReason = `Max tool calls reached (${guards.maxToolCalls})`;
          if (onGuard) onGuard({ guard: 'maxToolCalls', detail: stopReason });
          emit('guard_triggered', { guard: 'maxToolCalls', detail: stopReason });
          break;
        }

        // Check for duplicates / stuck
        const detection = loopDetector.check({ name: call.name, args: call.args });

        if (detection.isDuplicate) {
          emit('guard_triggered', {
            guard: 'duplicate',
            detail: `Duplicate call: ${call.name} (seen ${detection.count}x in window)`,
          });
          if (onGuard) onGuard({
            guard: 'duplicate',
            detail: `Duplicate call: ${call.name}`,
          });

          // Check retry limit
          const retryKey = `${call.name}:${JSON.stringify(call.args)}`;
          const retries = (retryCountMap.get(retryKey) || 0) + 1;
          retryCountMap.set(retryKey, retries);

          if (retries > guards.maxRetries) {
            degraded = true;
            stopReason = `Max retries exceeded for ${call.name} (${guards.maxRetries})`;
            break;
          }
        }

        if (detection.isStuck) {
          degraded = true;
          stopReason = `Agent stuck: ${call.name} called ${detection.count}x with same result`;
          if (onGuard) onGuard({ guard: 'stuck', detail: stopReason });
          emit('guard_triggered', { guard: 'stuck', detail: stopReason });
          break;
        }

        // Execute tool
        totalToolCalls++;
        const result = await executeTool(call.name, call.args);

        emit('tool_call', {
          name: call.name,
          args: call.args,
          cached: detection.isDuplicate,
          result: result.result || result.error,
        });
        if (onToolCall) onToolCall({
          name: call.name,
          args: call.args,
          cached: detection.isDuplicate,
        });

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result.result || result.error),
        });
      }

      if (degraded) break;
    }

    const duration = Date.now() - startTime;
    const costEstimate = budget.getSummary();

    lastStats = {
      steps: step,
      toolCalls: totalToolCalls,
      tokensUsed: budget.totalTokens,
      cost: costEstimate.estimatedCost,
      duration,
      degraded,
      stopReason,
      guardsHit: degraded ? [stopReason] : [],
    };

    const result = {
      content: finalContent,
      ...lastStats,
    };

    emit('complete', result);
    return result;
  }

  function getStats() {
    return lastStats;
  }

  function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event).push(handler);
  }

  function reset() {
    lastStats = null;
    listeners.clear();
  }

  return { run, getStats, on, reset };
}
