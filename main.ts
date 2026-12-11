// Ember Tail — entrypoint for the Pump.fun Paper Sprint on make.fun.
//
// The grader runs `node main.ts`. The vendored SDK shim owns the wire: it
// reads the hello and one batch per slot from stdin, keeps account and curve
// state current, and writes back one reply of orders per batch. Every
// trading decision lives in strategy.ts; this file only wires the two
// together, which keeps the strategy testable without a process around it.

import { runBot } from './vendor/makefun-bot.ts';
import { EmberTail } from './strategy.ts';

// One bot instance for the whole run: its tape, open trades and probe pace
// are the run's memory, and they are rebuilt from the batch stream alone,
// so a second execution over the same window decides identically.
const bot = new EmberTail();

await runBot({
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
