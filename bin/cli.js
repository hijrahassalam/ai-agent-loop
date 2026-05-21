#!/usr/bin/env node

import { createAgentLoop } from '../src/loop.js';
import { createBudgetTracker } from '../src/budget.js';

const args = process.argv.slice(2);
const command = args[0];

function usage() {
  console.log(`
ai-agent-loop — Guardrailed agentic execution engine

Usage:
  ai-agent-loop run <goal>          Run an agent task with guardrails
  ai-agent-loop stats               Show stats from last run
  ai-agent-loop help                Show this help

Options:
  --max-steps <n>       Max reasoning steps (default: 30)
  --max-tokens <n>      Token budget (default: 100000)
  --max-tool-calls <n>  Max tool calls (default: 100)
  --model <name>        Model to use (default: mimo-v2.5)
  --base-url <url>      Provider base URL
  --api-key <key>       Provider API key
  `);
}

if (!command || command === 'help') {
  usage();
  process.exit(0);
}

if (command === 'run') {
  const goal = args.slice(1).filter(a => !a.startsWith('--')).join(' ');
  if (!goal) {
    console.error('Error: provide a goal string');
    process.exit(1);
  }

  // Parse options
  function getOpt(name, defaultVal) {
    const idx = args.indexOf(`--${name}`);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : defaultVal;
  }

  const agent = createAgentLoop({
    provider: {
      baseUrl: getOpt('base-url', process.env.MIMO_BASE_URL || 'https://token-plan-sgp.xiaomimimo.com/v1'),
      apiKey: getOpt('api-key', process.env.MIMO_API_KEY || ''),
      model: getOpt('model', 'mimo-v2.5'),
    },
    guards: {
      maxSteps: parseInt(getOpt('max-steps', '30')),
      maxTokens: parseInt(getOpt('max-tokens', '100000')),
      maxToolCalls: parseInt(getOpt('max-tool-calls', '100')),
    },
    tools: [],
  });

  agent.on('step', ({ step, tokensUsed }) => {
    process.stderr.write(`  Step ${step} | ${tokensUsed} tokens\n`);
  });

  agent.on('guard_triggered', ({ guard, detail }) => {
    console.error(`  ⚠️  Guard: ${detail}`);
  });

  console.error(`\n🔁 Running: "${goal}"\n`);

  const result = await agent.run(goal);

  console.error(`\n✅ Done in ${result.steps} steps`);
  console.error(`   Tokens: ${result.tokensUsed} | Cost: ${result.cost}`);
  if (result.degraded) {
    console.error(`   ⚠️  Degraded: ${result.stopReason}`);
  }
  console.error('');
  console.log(result.content);
}
