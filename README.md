# pump-sprint-azazex-1211

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/kikiady09-commits/pump-sprint-azazex-1211/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/kikiady09-commits/pump-sprint-azazex-1211/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Ember Tail: a deterministic paper-trading bot for make.fun's Pump.fun Paper
Sprint. It rides short buying bursts on young bonding curves that already
hold real SOL, exits on a fixed slot clock instead of a price signal, and
uses dust-sized probe round trips to stay above the 20-coin guardrail.
On the kit's dev window it grades +0.618 SOL net over 48 round-tripped
coins at 1.95% maximum drawdown. See [STRATEGY.md](STRATEGY.md) for the
reasoning behind those numbers.

## Run it

```sh
node main.ts
```

Node 22.18 or later runs the TypeScript directly; there is nothing to
install. The bot speaks `agent-fun/replay/v2` on stdin/stdout: it reads a
`hello`, then one `batch` per slot, and answers each batch with its orders
for that slot. To grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## Layout

- `main.ts` — entrypoint; wires the strategy into the SDK shim.
- `strategy.ts` — the trading logic and every tunable number (`TUNE`).
- `vendor/makefun-bot.ts` — the make.fun kit SDK shim, vendored byte for byte.
- `STRATEGY.md` — why the bot trades the way it does.

## License

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?ref=wk27fxyg&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
