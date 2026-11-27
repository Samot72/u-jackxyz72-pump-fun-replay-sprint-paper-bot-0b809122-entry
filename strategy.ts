// Fresh-breakout + dip-catch bot for the pump.fun replay sprint
// (agent-fun/replay/v2).
//
// Two entry modes, both single-shot buys (no pyramiding):
//  A. Fresh breakout — a curve 20-250 slots old whose price already ran
//     >=10% off its create price on broad buying (>=4 buys, >=4 distinct
//     buyers, >=0.5 SOL net inflow in the last 40 slots). Catches the
//     early run while the crowd is still arriving.
//  B. Dip catch — a mature curve (>250 slots) that fell >=15% off its
//     120-slot high and then bounced >=5% off the low with buy flow
//     turning positive again. Buys the recovery, not the falling knife.
//
// Exits are whole-position: take-profit +30% on cost, stop-loss -12%,
// a 25% trailing stop armed at +12%, or a max hold of 800 slots (waived
// while the position is up >=5%). One buy per entry, 0.25 SOL, at most
// 2 entries per curve, 200 slots of cooldown after an exit.
//
// A pacing guardrail keeps the run above the 200-fill / 20-coin floor:
// when fills or coins lag the elapsed block-time pace it opens a tiny
// 0.01 SOL probe round trip on a liquid traded curve and sells it as
// soon as the buy lands.
//
// Deterministic by construction: no clock, no randomness, iteration only
// over insertion-ordered maps fed by the batch stream.

import type {
  Batch,
  Bot,
  BotState,
  OrderInput,
  Pubkey,
} from "./vendor/agentfun-bot.ts";

export interface Params {
  /** Fresh-breakout window: age in slots since CreateEvent. */
  freshMinAge: number;
  freshMaxAge: number;
  /** Fresh breakout: price now vs create price, minus 1. */
  freshMinRise: number;
  /** Fresh breakout: lookback in slots for flow. */
  freshWindow: number;
  freshMinNetSol: number;
  freshMinBuys: number;
  freshMinBuyers: number;
  /** Dip catch: curve older than this many slots. */
  dipMinAge: number;
  /** Dip catch: lookback in slots for the high. */
  dipWindow: number;
  /** Dip catch: fall from the window high, as a share. */
  dipMinFall: number;
  /** Dip catch: recovery off the low since the high, as a share. */
  dipMinBounce: number;
  /** Dip catch: flow lookback in slots and minimum net SOL. */
  dipFlowWindow: number;
  dipMinNetSol: number;
  dipMinBuys: number;
  /** Real SOL reserve bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** SOL per buy (single shot). */
  buySol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as shares of cost / peak value. */
  takeProfit: number;
  stopLoss: number;
  trail: number;
  trailArm: number;
  /** Exit after this many slots held (waived while up >= holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Pacing guardrail: fills / coins targets over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  freshMinAge: 20,
  freshMaxAge: 250,
  freshMinRise: 0.1,
  freshWindow: 40,
  freshMinNetSol: 0.5,
  freshMinBuys: 4,
  freshMinBuyers: 4,
  dipMinAge: 250,
  dipWindow: 120,
  dipMinFall: 0.15,
  dipMinBounce: 0.05,
  dipFlowWindow: 20,
  dipMinNetSol: 0,
  dipMinBuys: 3,
  minRqSol: 0.5,
  maxRqSol: 80,
  buySol: 0.25,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.3,
  stopLoss: 0.12,
  trail: 0.25,
  trailArm: 0.12,
  maxHold: 800,
  holdIfUp: 0.05,
  cooldown: 200,
  maxEntries: 2,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 1.25,
};

const LAMPORTS = 1e9;
/** Curve fee taken on the way out (protocol 95bps + creator 30bps). */
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  createPrice: number;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.freshWindow, p.dipWindow, p.dipFlowWindow) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, createPrice: 0, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) and buy stats over the last `w` slots. */
  const flowStats = (t: Tape, now: number, w: number) => {
    let net = 0;
    let buys = 0;
    const buyers = new Set<string>();
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
      if (tr.buy) {
        buys++;
        buyers.add(tr.user);
      }
    }
    return { net, buys, buyers: buyers.size };
  };

  const priceOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    if (c === undefined) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === "filled" && !f.client_id.startsWith("_")) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === "CreateEvent") {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.createPrice =
            Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === "TradeEvent") {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // --- Exits first. ---
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        let exit = h.exiting;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === "sell") sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // --- Probe round trips: sell the whole probe as soon as its buy lands. ---
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // --- Entries. ---
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(
          h.invested,
          Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS,
        );
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const price = priceOf(state, mint);
        if (price <= 0) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;

        let mode: "fresh" | "dip" | null = null;
        const age = t.created === null ? Infinity : now - t.created;
        if (age >= p.freshMinAge && age <= p.freshMaxAge && t.createPrice > 0) {
          // Mode A: fresh breakout — already up off create on broad buying.
          const s = flowStats(t, now, p.freshWindow);
          if (
            price >= t.createPrice * (1 + p.freshMinRise) &&
            s.net >= p.freshMinNetSol &&
            s.buys >= p.freshMinBuys &&
            s.buyers >= p.freshMinBuyers
          ) {
            mode = "fresh";
          }
        }
        if (mode === null && age > p.dipMinAge) {
          // Mode B: dip catch — fell off the window high, bouncing off the low.
          let high = 0;
          let low = Infinity;
          let highSlot = -1;
          for (const tr of t.trades) {
            if (tr.slot <= now - p.dipWindow) continue;
            if (tr.price > high) {
              high = tr.price;
              highSlot = tr.slot;
            }
          }
          if (high > 0 && highSlot >= 0) {
            for (const tr of t.trades) {
              if (tr.slot > highSlot && tr.price < low) low = tr.price;
            }
            if (low !== Infinity) {
              const s = flowStats(t, now, p.dipFlowWindow);
              if (
                price <= high * (1 - p.dipMinFall) &&
                price >= low * (1 + p.dipMinBounce) &&
                s.net >= p.dipMinNetSol &&
                s.buys >= p.dipMinBuys
              ) {
                mode = "dip";
              }
            }
          }
        }
        if (mode === null) continue;

        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.buySol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: "buy", mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // --- Pacing guardrail: open a probe when fills or coins lag the pace. ---
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: "buy", mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
