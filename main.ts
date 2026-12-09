import { runBot, type BotState, type Batch, type OrderInput } from './vendor/makefun-bot.ts';

// All decisions depend only on the replay. Amounts and liquidation accounting use integers.
const SOL = 1_000_000_000n;
const P = {
  window: 60, age: 1000, net: 0.5, buyers: 3, rise: 0.015,
  nearHigh: 0.95, maxRise: 0.4, concentration: 0.85,
  minReserve: 20, maxReserve: 75, initial: 0.15, add: 0.15, stake: 0.8,
  stop: 0.10, trail: 0.12, arm: 0.08, hold: 600,
  addStep: 0.03, mainSlots: 4, exposure: 3,
  probe: 0.012, targetCoins: 26, targetFills: 0, paceSlots: 36000,
};
type Tick = { slot: number; price: number; amount: number; buy: boolean; user: string };
type Tape = {
  born: number; ticks: Tick[]; rounds: number; cooldown: number;
  feeBps: bigint; last: number;
};
type Life = {
  opened: number; bestRatio: number; lastAdd: number; spent: bigint;
  probe: boolean; closing: boolean; bought: boolean;
};
const tapes = new Map<string, Tape>();
const lives = new Map<string, Life>();
const tradedCoins = new Set<string>();
const boughtVolume = new Map<string, bigint>();
const soldVolume = new Map<string, bigint>();
let filled = 0;
let startSlot = -1;
let peakEquity = 10 * Number(SOL);
let halted = false;

function tape(mint: string, slot: number): Tape {
  let t = tapes.get(mint);
  if (!t) {
    t = { born: slot, ticks: [], rounds: 0, cooldown: -1, feeBps: 125n, last: slot };
    tapes.set(mint, t);
  }
  return t;
}
function lamports(sol: number): bigint { return BigInt(Math.floor(sol * 1e9)); }
function minimum(...values: bigint[]): bigint {
  return values.reduce((a, b) => a < b ? a : b);
}

function pressure(t: Tape, slot: number): { valid: boolean; net: number; price: number } {
  let base = 0, last = 0, high = 0, old = 0, recent = 0, bought = 0, largest = 0;
  const wallets = new Map<string, number>();
  for (const x of t.ticks) {
    if (x.slot <= slot - P.window) { base = x.price; continue; }
    if (!base) base = x.price;
    last = x.price;
    high = Math.max(high, last);
    const sign = x.buy ? x.amount : -x.amount;
    if (x.slot <= slot - P.window / 2) old += sign;
    else recent += sign;
    if (x.buy) {
      bought += x.amount;
      const total = (wallets.get(x.user) ?? 0) + x.amount;
      wallets.set(x.user, total);
      largest = Math.max(largest, total);
    }
  }
  const rise = base > 0 ? last / base - 1 : 0;
  return {
    valid: wallets.size >= P.buyers && old + recent >= P.net && recent > 0 && recent >= old &&
      rise >= P.rise && rise <= P.maxRise && last >= high * P.nearHigh &&
      largest <= bought * P.concentration,
    net: old + recent, price: last,
  };
}

await runBot({
  onHello(state) { peakEquity = Number(state.cash); },
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    if (startSlot < 0) startSlot = now;
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (!f.client_id.startsWith('_')) filled++;
      const volume = f.side === 'buy' ? boughtVolume : soldVolume;
      volume.set(f.mint, (volume.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
      if ((boughtVolume.get(f.mint) ?? 0n) >= 10_000_000n &&
          (soldVolume.get(f.mint) ?? 0n) >= 10_000_000n) tradedCoins.add(f.mint);
      const h = lives.get(f.mint);
      if (h && f.side === 'buy') h.bought = true;
    }
    const touched = new Set<string>();
    for (const e of batch.events) {
      const t = tape(e.mint, now);
      if (e.event === 'CreateEvent') t.born = e.slot;
      if (e.event !== 'TradeEvent') continue;
      t.last = e.slot;
      t.feeBps = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
      t.ticks.push({ slot: e.slot, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        amount: Number(e.quote_amount || e.sol_amount) / 1e9, buy: e.is_buy, user: e.user });
      touched.add(e.mint);
    }
    for (const mint of touched) {
      const t = tapes.get(mint)!;
      let n = 0;
      // Retain one observation preceding the window so a first buy is measured against its pre-run price.
      while (n + 1 < t.ticks.length && t.ticks[n + 1].slot <= now - 2500) n++;
      if (n) t.ticks.splice(0, n);
      if (t.ticks.length > 2048) t.ticks.splice(0, t.ticks.length - 2048);
    }
    const busy = new Set<string>();
    let pendingSpend = 0n;
    for (const x of state.pending.values()) {
      busy.add(x.order.mint);
      if (x.order.side === 'buy') pendingSpend += BigInt(x.order.quote_lamports);
    }
    const marks = new Map(batch.marks.map(m => [m.mint, m]));
    const values = new Map<string, bigint>();
    let equity = state.cash;
    let exposure = pendingSpend;
    for (const [mint, pos] of state.positions) {
      const c = marks.get(mint) ?? state.curves.get(mint);
      let value = 0n;
      if (c) {
        const vq = BigInt(c.virtual_quote_reserves), vt = BigInt(c.virtual_token_reserves);
        const rq = BigInt(c.real_quote_reserves);
        if (vt + pos.token_amount > 0n) {
          const gross = minimum(pos.token_amount * vq / (vt + pos.token_amount), rq);
          const fee = tapes.get(mint)?.feeBps ?? BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
          value = gross - (gross * fee + 9999n) / 10000n - state.txFeeLamports();
          if (value < 0n) value = 0n;
        }
      }
      values.set(mint, value);
      equity += value;
      exposure += pos.cost_lamports;
    }
    peakEquity = Math.max(peakEquity, Number(equity));
    // Permanent defensive mode after a 28% drawdown; all positions are still eligible to exit.
    if (Number(equity) < peakEquity * 0.72) halted = true;
    const orders: OrderInput[] = [];
    const limit = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let room = minimum(lamports(P.exposure), equity * 40n / 100n) - exposure;
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let mainCount = [...lives.values()].filter(h => !h.probe).length;

    for (const [mint, h] of lives) {
      const pos = state.positions.get(mint);
      if (!pos) {
        if (!busy.has(mint)) {
          lives.delete(mint);
          const t = tapes.get(mint)!;
          if (h.bought) { t.cooldown = now + 200; t.rounds++; }
        }
        continue;
      }
      const ratio = Number(values.get(mint) ?? 0n) / Number(pos.cost_lamports);
      h.bestRatio = Math.max(h.bestRatio, ratio);
      if (h.probe || halted || ratio <= 1 - P.stop || now - h.opened >= P.hold ||
          (h.bestRatio >= 1 + P.arm && ratio <= h.bestRatio * (1 - P.trail))) h.closing = true;
      if (busy.has(mint) || orders.length >= limit) continue;
      const c = state.curves.get(mint);
      if (!c || c.complete) continue;
      if (h.closing) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        free -= tx;
        continue;
      }
      const signal = pressure(tapes.get(mint)!, now);
      if (signal.net <= 0 || signal.price < h.lastAdd * (1 + P.addStep) || ratio < 1.05) continue;
      const amount = minimum(lamports(P.add), lamports(P.stake) - h.spent,
        state.maxBuyLamports(mint) * 94n / 100n, room, free - tx - equity * 55n / 100n);
      if (amount < 15_000_000n) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 150 });
      h.spent += amount;
      h.lastAdd = signal.price;
      room -= amount;
      free -= amount + tx;
    }

    const enter = (mint: string, probe: boolean, price: number): boolean => {
      if (halted || slots <= 0 || orders.length >= limit || lives.has(mint) || busy.has(mint)) return false;
      const c = state.curves.get(mint);
      if (!c || c.complete) return false;
      const amount = minimum(lamports(probe ? P.probe : P.initial), state.maxBuyLamports(mint) * 94n / 100n,
        room, free - tx - equity * 55n / 100n);
      if (amount < (probe ? 12_000_000n : 15_000_000n)) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: probe ? 400 : 150 });
      lives.set(mint, { opened: now, bestRatio: 0, lastAdd: price, spent: amount,
        probe, closing: false, bought: false });
      free -= amount + tx; room -= amount; slots--;
      return true;
    };
    const candidates: { mint: string; score: number; price: number }[] = [];
    for (const mint of touched) {
      const t = tapes.get(mint)!, c = state.curves.get(mint)!;
      if (lives.has(mint) || now < t.cooldown || t.rounds >= 2 || now - t.born < P.age || c.complete) continue;
      const reserve = Number(c.real_quote_reserves) / 1e9;
      if (reserve < P.minReserve || reserve > P.maxReserve) continue;
      const s = pressure(t, now);
      let priorHigh = 0;
      for (const x of t.ticks) if (x.slot > now - 2500 && x.slot < now - P.window) priorHigh = Math.max(priorHigh, x.price);
      const recovery = priorHigh > 0 && s.price / priorHigh >= 0.55 && s.price / priorHigh <= 0.8;
      if (s.valid && recovery) candidates.push({ mint, score: s.net, price: s.price });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
    for (const c of candidates) {
      if (mainCount >= P.mainSlots) break;
      if (enter(c.mint, false, c.price)) mainCount++;
    }
    // Pace probes from replay slots only. Leave a two-hour margin in a six-hour run.
    const progress = Math.min(1, (now - startSlot) / P.paceSlots);
    const needCoin = tradedCoins.size < Math.ceil(P.targetCoins * progress);
    const needFill = filled < Math.ceil(P.targetFills * progress);
    if ((needCoin || needFill) && ![...lives.values()].some(h => h.probe)) {
      const probes = [...touched].filter(mint => {
        const t = tapes.get(mint)!, c = state.curves.get(mint)!;
        return now - t.born >= P.age && now >= t.cooldown && !c.complete &&
          c.real_quote_reserves >= 3n * SOL && (!needCoin || !tradedCoins.has(mint));
      });
      probes.sort((a, b) => {
        const av = state.curves.get(a)!.real_quote_reserves, bv = state.curves.get(b)!.real_quote_reserves;
        return av > bv ? -1 : av < bv ? 1 : a < b ? -1 : 1;
      });
      for (const mint of probes) if (enter(mint, true, 0)) break;
    }
    return orders;
  },
});
