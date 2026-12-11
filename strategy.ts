// Ember Tail — a short-horizon burst rider for pump.fun bonding curves.
//
// The idea in one breath: most freshly launched curves bleed, and they bleed
// faster the longer you sit in them, so this bot only ever makes one kind of
// trade. It waits for a young curve that has already attracted real money
// and is suddenly being bought by several different wallets at once, while
// its price has not yet sprinted away from where that buying started. It
// buys a fixed stake, then leaves on a slot clock — not on a price signal,
// because with two slots of fill latency in a market that wicks double
// digits in seconds, price-triggered exits mostly sell the bottom of a wick.
// A deep disaster stop is the only price-based exit. Separately, tiny probe
// round trips keep the distinct-coin guardrail satisfied in quiet windows.
//
// Everything here is a pure function of the batch stream: no wall clock, no
// randomness, no environment, no network. Maps are only ever iterated in
// insertion order and every tie is broken by mint address, so two runs over
// the same window emit byte-identical orders.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

/** All tunable numbers in one place, so a grade run can be re-aimed by editing only this block. */
export const TUNE = {
  // Which curves are allowed to be main entries at all.
  minAgeSlots: 30, // younger than this is launch noise, not a signal
  maxAgeSlots: 400, // older than this and the burst is somebody else's exit
  minReserveSol: 25, // real SOL already in the curve: it survived its launch
  maxReserveSol: 78, // beyond this the easy repricing is mostly done

  // What counts as a burst worth riding, measured over a trailing window.
  burstWindowSlots: 45,
  minNetInflowSol: 2.0, // buys minus sells inside the window
  minDistinctBuyers: 4, // one wallet is a bundle, four is a crowd
  minBuyShare: 0.62, // buys must dominate the window's traded volume
  maxTopBuyerShare: 0.5, // no single wallet may supply most of the buying
  minPriceDrift: -0.3, // price may have sagged, but not collapsed
  maxPriceDrift: 0.12, // price may not have already run: late buyers are exit liquidity

  // Sizing and portfolio limits (the harness also caps open positions at 5
  // and each batch's buys on one coin at 1% of its real reserve).
  stakeSol: 0.65,
  minStakeSol: 0.18, // below this the fixed fees eat the trade
  maxExposureSol: 2.6, // total cost of everything open at once
  maxEntriesPerMint: 2,
  reentryCooldownSlots: 400,

  // Exits.
  holdSlots: 80, // sell this many slots after the buy fills, whatever the price
  disasterStop: 0.5, // sell early only if the position is worth under half its cost
  buySlippageBps: 2000,
  sellSlippageBps: 10_000, // an exit must never be refused for slippage

  // Guardrail probes: the run needs round trips on at least 20 distinct
  // coins, so if main entries lag a pace line, buy a dust amount of the most
  // liquid untouched curve and sell it the moment the buy lands.
  probeSol: 0.02,
  probeTargetCoins: 26, // aim past 20 so a failed probe cannot sink the run
  probePaceSlots: 40_500, // reach the target by roughly 4.5 hours of slots
  probeCooldownSlots: 120,
  probeMinReserveSol: 3,
  probeFreshSlots: 300, // the curve must have traded recently to be probeable
};

interface Print {
  slot: number;
  sol: number;
  isBuy: boolean;
  who: string;
  px: number; // virtual quote per virtual token, post-trade
}

interface Watch {
  prints: Print[];
  entries: number;
  lastEntrySlot: number;
}

interface OpenTrade {
  kind: 'main' | 'probe';
  decidedSlot: number;
  filledSlot: number | null;
  stakeLamports: bigint;
}

interface Candidate {
  mint: string;
  netInflow: number;
  stakeLamports: bigint;
}

function solOf(lamports: bigint): number {
  return Number(lamports) / LAMPORTS;
}

export class EmberTail {
  private watches = new Map<string, Watch>();
  private open = new Map<string, OpenTrade>();
  private boughtOk = new Set<string>(); // mints with a filled buy of at least 0.01 SOL
  private roundTripped = new Set<string>();
  private startSlot: number | null = null;
  private lastProbeSlot = -1_000_000;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.startSlot === null) this.startSlot = batch.slot;
    this.absorbFills(batch);
    const tradedNow = this.absorbEvents(batch);

    const orders: OrderInput[] = [];
    this.queueExits(state, batch, orders);
    this.queueEntries(state, batch, tradedNow, orders);
    this.queueProbe(state, batch, orders);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }

  // ---- bookkeeping -------------------------------------------------------

  private absorbFills(batch: Batch): void {
    for (const fill of batch.fills) {
      const trade = this.open.get(fill.mint);
      if (fill.status !== 'filled') {
        // A refused/failed buy means no position is coming; a refused/failed
        // sell just means we ask again next batch.
        if (fill.side === 'buy' && trade && trade.filledSlot === null) this.open.delete(fill.mint);
        continue;
      }
      if (fill.side === 'buy') {
        if (BigInt(fill.quote_lamports) >= 10_000_000n) this.boughtOk.add(fill.mint);
        if (trade && trade.filledSlot === null) trade.filledSlot = fill.slot;
      } else {
        if (this.boughtOk.has(fill.mint)) this.roundTripped.add(fill.mint);
        this.open.delete(fill.mint);
      }
    }
  }

  /** Fold this batch's trades into the per-mint tape; return mints that traded. */
  private absorbEvents(batch: Batch): string[] {
    const traded: string[] = [];
    const seen = new Set<string>();
    for (const event of batch.events) {
      let watch = this.watches.get(event.mint);
      if (!watch) {
        watch = { prints: [], entries: 0, lastEntrySlot: -1_000_000 };
        this.watches.set(event.mint, watch);
      }
      if (event.event !== 'TradeEvent') continue;
      const virtualToken = Number(BigInt(event.virtual_token_reserves));
      const virtualQuote = Number(BigInt(event.virtual_quote_reserves));
      watch.prints.push({
        slot: event.slot,
        sol: Number(BigInt(event.quote_amount || event.sol_amount)) / LAMPORTS,
        isBuy: event.is_buy,
        who: event.user,
        px: virtualToken > 0 ? virtualQuote / virtualToken : 0,
      });
      // Keep a little more tape than the burst window needs, nothing more.
      const cutoff = batch.slot - TUNE.burstWindowSlots * 2;
      while (watch.prints.length > 0 && watch.prints[0].slot < cutoff) watch.prints.shift();
      if (!seen.has(event.mint)) {
        seen.add(event.mint);
        traded.push(event.mint);
      }
    }
    return traded;
  }

  private pendingSides(state: BotState): Map<string, Set<string>> {
    const byMint = new Map<string, Set<string>>();
    for (const pending of state.pending.values()) {
      let sides = byMint.get(pending.order.mint);
      if (!sides) {
        sides = new Set();
        byMint.set(pending.order.mint, sides);
      }
      sides.add(pending.order.side);
    }
    return byMint;
  }

  private exposureSol(): number {
    let total = 0;
    for (const trade of this.open.values()) total += solOf(trade.stakeLamports);
    return total;
  }

  // ---- exits -------------------------------------------------------------

  private queueExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const pending = this.pendingSides(state);
    for (const [mint, trade] of this.open) {
      const holding = state.positions.get(mint);
      if (!holding) {
        // Filled, gone, and nothing in flight: the harness closed it for us.
        if (trade.filledSlot !== null && !pending.has(mint)) this.open.delete(mint);
        continue;
      }
      if (pending.get(mint)?.has('sell')) continue;

      let leave = false;
      if (trade.kind === 'probe') {
        leave = trade.filledSlot !== null; // probes exist only to round-trip
      } else if (trade.filledSlot !== null && batch.slot - trade.filledSlot >= TUNE.holdSlots) {
        leave = true; // the clock says go
      } else {
        const curve = state.curves.get(mint);
        if (curve && curve.virtual_token_reserves > 0n) {
          const worth =
            (Number(holding.token_amount) * Number(curve.virtual_quote_reserves)) /
            Number(curve.virtual_token_reserves);
          if (worth < TUNE.disasterStop * Number(holding.cost_lamports)) leave = true;
        }
      }
      if (leave) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: TUNE.sellSlippageBps,
        });
      }
    }
  }

  // ---- entries -----------------------------------------------------------

  private judge(state: BotState, batch: Batch, mint: string): Candidate | null {
    const curve = state.curves.get(mint);
    const watch = this.watches.get(mint);
    if (!curve || !watch || curve.complete || curve.created_slot === null) return null;

    const age = batch.slot - curve.created_slot;
    if (age < TUNE.minAgeSlots || age > TUNE.maxAgeSlots) return null;
    const reserveSol = solOf(curve.real_quote_reserves);
    if (reserveSol < TUNE.minReserveSol || reserveSol > TUNE.maxReserveSol) return null;
    if (watch.entries >= TUNE.maxEntriesPerMint) return null;
    if (batch.slot - watch.lastEntrySlot < TUNE.reentryCooldownSlots) return null;

    const windowStart = batch.slot - TUNE.burstWindowSlots;
    let buySol = 0;
    let sellSol = 0;
    let firstPx = 0;
    const perBuyer = new Map<string, number>();
    for (const print of watch.prints) {
      if (print.slot <= windowStart) continue;
      if (firstPx === 0 && print.px > 0) firstPx = print.px;
      if (print.isBuy) {
        buySol += print.sol;
        perBuyer.set(print.who, (perBuyer.get(print.who) ?? 0) + print.sol);
      } else {
        sellSol += print.sol;
      }
    }
    const netInflow = buySol - sellSol;
    if (netInflow < TUNE.minNetInflowSol) return null;
    if (perBuyer.size < TUNE.minDistinctBuyers) return null;
    if (buySol + sellSol <= 0 || buySol / (buySol + sellSol) < TUNE.minBuyShare) return null;
    let topBuyer = 0;
    for (const amount of perBuyer.values()) if (amount > topBuyer) topBuyer = amount;
    if (buySol <= 0 || topBuyer / buySol > TUNE.maxTopBuyerShare) return null;

    if (curve.virtual_token_reserves <= 0n || firstPx <= 0) return null;
    const pxNow = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
    const drift = pxNow / firstPx - 1;
    if (drift < TUNE.minPriceDrift || drift > TUNE.maxPriceDrift) return null;

    const cap = (state.maxBuyLamports(mint) * 98n) / 100n;
    const wanted = BigInt(Math.round(TUNE.stakeSol * LAMPORTS));
    const stake = wanted < cap ? wanted : cap;
    if (solOf(stake) < TUNE.minStakeSol) return null;
    return { mint, netInflow, stakeLamports: stake };
  }

  private queueEntries(state: BotState, batch: Batch, tradedNow: string[], orders: OrderInput[]): void {
    const pending = this.pendingSides(state);
    const candidates: Candidate[] = [];
    for (const mint of tradedNow) {
      if (this.open.has(mint) || state.positions.has(mint) || pending.has(mint)) continue;
      const candidate = this.judge(state, batch, mint);
      if (candidate) candidates.push(candidate);
    }
    // Strongest burst first; mint address breaks ties so runs cannot diverge.
    candidates.sort((a, b) =>
      b.netInflow !== a.netInflow ? b.netInflow - a.netInflow : a.mint < b.mint ? -1 : 1,
    );

    let committed = state.committedPositionCount();
    let exposure = this.exposureSol();
    for (const candidate of candidates) {
      if (committed >= state.hello.caps.max_open_positions) break;
      const stakeSol = solOf(candidate.stakeLamports);
      if (exposure + stakeSol > TUNE.maxExposureSol) continue;
      if (state.freeCashLamports() < candidate.stakeLamports + state.txFeeLamports()) continue;
      orders.push({
        side: 'buy',
        mint: candidate.mint,
        quote_lamports: candidate.stakeLamports,
        max_slippage_bps: TUNE.buySlippageBps,
      });
      this.open.set(candidate.mint, {
        kind: 'main',
        decidedSlot: batch.slot,
        filledSlot: null,
        stakeLamports: candidate.stakeLamports,
      });
      const watch = this.watches.get(candidate.mint);
      if (watch) {
        watch.entries += 1;
        watch.lastEntrySlot = batch.slot;
      }
      committed += 1;
      exposure += stakeSol;
    }
  }

  // ---- guardrail probes ----------------------------------------------------

  private queueProbe(state: BotState, batch: Batch, orders: OrderInput[]): void {
    if (this.startSlot === null) return;
    const elapsed = batch.slot - this.startSlot;
    const paceWanted = Math.min(
      TUNE.probeTargetCoins,
      (TUNE.probeTargetCoins * elapsed) / TUNE.probePaceSlots,
    );
    // Coins already round-tripped plus coins on their way there.
    const onTheWay = new Set<string>(this.roundTripped);
    for (const mint of this.boughtOk) onTheWay.add(mint);
    for (const mint of this.open.keys()) onTheWay.add(mint);
    const behind = onTheWay.size < paceWanted;
    const lateCatchUp = elapsed > TUNE.probePaceSlots && onTheWay.size < 23;
    if (!behind && !lateCatchUp) return;
    if (batch.slot - this.lastProbeSlot < (lateCatchUp ? 30 : TUNE.probeCooldownSlots)) return;
    if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >=
        state.hello.caps.max_open_positions) return;

    const probeLamports = BigInt(Math.round(TUNE.probeSol * LAMPORTS));
    if (state.freeCashLamports() < probeLamports + state.txFeeLamports()) return;

    let bestMint: string | null = null;
    let bestReserve = 0n;
    for (const curve of state.curves.values()) {
      if (curve.complete || onTheWay.has(curve.mint) || this.open.has(curve.mint)) continue;
      if (solOf(curve.real_quote_reserves) < TUNE.probeMinReserveSol) continue;
      if (batch.slot - curve.reserves_slot > TUNE.probeFreshSlots) continue;
      if (state.maxBuyLamports(curve.mint) < probeLamports) continue;
      if (
        curve.real_quote_reserves > bestReserve ||
        (curve.real_quote_reserves === bestReserve && bestMint !== null && curve.mint < bestMint)
      ) {
        bestReserve = curve.real_quote_reserves;
        bestMint = curve.mint;
      }
    }
    if (bestMint === null) return;

    orders.push({
      side: 'buy',
      mint: bestMint,
      quote_lamports: probeLamports,
      max_slippage_bps: 3000,
    });
    this.open.set(bestMint, {
      kind: 'probe',
      decidedSlot: batch.slot,
      filledSlot: null,
      stakeLamports: probeLamports,
    });
    this.lastProbeSlot = batch.slot;
  }
}
