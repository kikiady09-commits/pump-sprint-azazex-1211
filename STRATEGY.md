# Ember Tail — strategy notes

## The setting

Net PnL over an unseen six-hour replay of pump.fun bonding curves, starting
from 10 SOL of paper money. At most 5 open positions, each batch's buys on
one coin capped at 1% of that curve's real SOL reserve, orders filling two
slots after the decision, roughly 1.25% curve fees per trade plus a small
fixed transaction fee, and about 2% of transactions failing. A paid place
needs net PnL above zero, round trips of at least 0.01 SOL on at least 20
distinct coins, and maximum drawdown at or below 50%.

## The one trade

Most new curves bleed, and forward returns decay with holding time, so the
bot makes exactly one kind of trade and keeps it short:

- **Where:** a curve 30–400 slots old whose real reserve already holds
  25–78 SOL. It survived its launch and attracted serious money, but has not
  grown so large that the easy repricing is finished.
- **When:** over the trailing 45 slots, net inflow (buys minus sells) of at
  least 2.0 SOL from at least 4 distinct buyers, buys making up at least 62%
  of traded volume, no single wallet supplying over half the buying, and the
  price still between −30% and +12% of where the window started. A burst
  from one wallet is a bundle preparing to dump; a price that has already
  run means late buyers are somebody's exit liquidity.
- **Size:** 0.65 SOL, clipped to 98% of the batch size cap (so usually
  0.25–0.65 SOL), at most 2.6 SOL of cost open at once, a coin entered at
  most twice with a 400-slot cooldown, same-slot candidates ranked by net
  inflow.
- **Exit:** sell everything 80 slots after the buy fills, whatever the
  price. With two slots of latency in a market that wicks 10–20% in
  seconds, stop-losses sell wick bottoms and take-profits sell just before
  the move; in local grades both lost to the clock. The only price-based
  exit is a disaster stop if the position is worth under half its cost.
  Sells tolerate maximum slippage and are resent after a failed
  transaction, so an exit is never refused.

## Guardrail probes

Main entries alone might not reach 20 round-tripped coins in a quiet six
hours. If the count (round-tripped plus on-the-way) lags a pace line that
reaches 26 coins by about 4.5 hours of slots, the bot buys 0.02 SOL of the
most liquid untouched curve that traded recently and sells it as soon as the
buy lands. Each probe costs roughly 0.0007 SOL all-in; a handful insure the
minimum. The exposure cap and short holds keep drawdown far from 50%.

## What local grading showed

On the kit's published dev window, successive versions graded: hold 60 and
hold 110 slots both lost money where hold 80 made money, and lowering the
net-inflow threshold from 3.5 to 2.0 SOL (more, earlier entries) improved
dev PnL at every step. The final parameters grade at +0.618 SOL net on dev
(96 fills, 48 round-tripped coins, 35% win rate, 1.95% maximum drawdown,
guardrails met, both executions byte-identical), stay positive (+0.09 SOL)
even without their three best coins, and stay positive at twice the fees. That is one window, not a
promise: the 90% interval around the dev result still crosses zero, and the
final window is a different six hours.

## Determinism

The bot is a pure function of the batch stream: no clock, no randomness, no
environment, no network, iteration only over insertion-ordered maps, ties
broken by mint address. The two graded executions match byte for byte.
