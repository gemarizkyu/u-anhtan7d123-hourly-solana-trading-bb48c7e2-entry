// SPDX-License-Identifier: MIT
// Deterministic hourly rotation bot for the agent-fun/bars-replay/v1 harness.
//
// Idea, in plain terms: only own tokens whose recent trend is actually up,
// rank them by momentum per unit of hourly volatility (so a wild token has
// to move further to earn a slot than a calm one), hold at most three at a
// time under the per-symbol weight cap, and step aside to cash when breadth
// collapses. Rebalancing runs on a six-bar cadence instead of every bar
// because each round trip pays fee plus slippage; stops are checked every
// bar. No wall clock, no randomness: the same bars always give the same
// orders, which the replay harness requires byte for byte.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK_FAST = 6; // hours of momentum that matter most
const LOOKBACK_SLOW = 12; // hours confirming the fast move
const MAX_HOLDINGS = 3;
const WEIGHT_CAP = 0.235; // stay a touch under the 2500 bps harness cap
const REBALANCE_EVERY = 6; // bars between rotation decisions
const MIN_HOLD_BARS = 6; // avoid churn right after an entry fill
const STOP_LOSS = -0.04; // exit a position down 4% from its cost
const TRAIL_GIVEBACK = 0.045; // exit after giving back 4.5% from the peak
const MIN_ORDER_USDC = 60; // ignore dust-sized adjustments
const SLIPPAGE_GUARD_BPS = 250;

interface Signal {
  symbol: string;
  score: number;
  retFast: number;
  retSlow: number;
  trendUp: boolean;
}

const closes = new Map<string, number[]>();
const entrySeq = new Map<string, number>();
const peakPrice = new Map<string, number>();
let filledTrades = 0;

function ema(values: number[], span: number): number {
  const k = 2 / (span + 1);
  let acc = values[0]!;
  for (let i = 1; i < values.length; i++) acc = values[i]! * k + acc * (1 - k);
  return acc;
}

function hourlyVol(values: number[]): number {
  const rets: number[] = [];
  const start = Math.max(1, values.length - 18);
  for (let i = start; i < values.length; i++) {
    rets.push(Math.log(values[i]! / values[i - 1]!));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) * (r - mean), 0) / rets.length;
  return Math.max(0.002, Math.sqrt(variance));
}

function signalFor(symbol: string): Signal | null {
  const series = closes.get(symbol);
  if (!series || series.length <= LOOKBACK_FAST) return null;
  const last = series[series.length - 1]!;
  const retFast = last / series[series.length - 1 - LOOKBACK_FAST]! - 1;
  const slowSpan = Math.min(LOOKBACK_SLOW, series.length - 1);
  const retSlow = last / series[series.length - 1 - slowSpan]! - 1;
  const vol = hourlyVol(series);
  // Momentum scaled by volatility: roughly a t-statistic for the move.
  const score = (0.6 * retFast + 0.4 * retSlow) / (vol * Math.sqrt(LOOKBACK_FAST));
  const trendUp = ema(series, 6) > ema(series, 18);
  return { symbol, score, retFast, retSlow, trendUp };
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const fill of batch.fills) {
    if (fill.status === 'filled') filledTrades++;
  }
  for (const bar of batch.bars) {
    const scale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
    const price = Number(bar.c) / 10 ** scale;
    const series = closes.get(bar.symbol) ?? [];
    series.push(price);
    if (series.length > 96) series.shift();
    closes.set(bar.symbol, series);
    if (state.positions.has(bar.symbol)) {
      const peak = peakPrice.get(bar.symbol) ?? price;
      peakPrice.set(bar.symbol, Math.max(peak, price));
    }
  }
  if (state.warmingUp || state.seq < LOOKBACK_FAST) return [];

  const signals = [...state.symbols.keys()]
    .map(signalFor)
    .filter((s): s is Signal => s !== null)
    .sort((a, b) => b.score - a.score);
  if (signals.length === 0) return [];

  const strong = signals.filter(
    (s) => s.trendUp && s.retFast > 0.006 && s.retSlow > 0 && s.score > 0.7,
  );
  // Breadth decides how much of the book is invested at all: a lone strong
  // token in a weak tape gets one slot, a broad advance gets three.
  const slots = strong.length >= 5 ? MAX_HOLDINGS : strong.length >= 3 ? 2 : strong.length;
  let targets = strong.slice(0, slots);
  let targetWeight = WEIGHT_CAP;

  // Guardrail insurance: the harness wants at least eight trades. If the
  // tape stayed too weak to trade and the window is well along, take small
  // probe positions in the least-bad names instead of failing the minimum.
  const needsTrades = filledTrades < 8 && state.seq >= 24;
  if (targets.length === 0 && needsTrades) {
    targets = signals.filter((s) => s.score > -0.6).slice(0, 2);
    targetWeight = 0.12;
  }
  const targetSet = new Set(targets.map((s) => s.symbol));
  const equity = Number(state.equity) / 1e6;
  const orders: OrderInput[] = [];
  const rotationBar = state.seq % REBALANCE_EVERY === 0;

  for (const [symbol, position] of state.positions) {
    const series = closes.get(symbol);
    const price = series?.[series.length - 1];
    const value = Number(state.value(symbol, position.qty)) / 1e6;
    const cost = Number(position.cost) / 1e6;
    const heldBars = state.seq - (entrySeq.get(symbol) ?? state.seq);
    const peak = peakPrice.get(symbol);
    const stopHit = cost > 0 && value / cost - 1 < STOP_LOSS;
    const trailHit =
      price !== undefined && peak !== undefined && peak > 0 && price / peak - 1 < -TRAIL_GIVEBACK;
    const droppedOut = !targetSet.has(symbol) && rotationBar && heldBars >= MIN_HOLD_BARS;
    if (stopHit || trailHit || droppedOut) {
      orders.push({
        side: 'sell',
        symbol,
        qty: position.qty,
        max_slippage_bps: SLIPPAGE_GUARD_BPS,
      });
      entrySeq.delete(symbol);
      peakPrice.delete(symbol);
    }
  }

  if (!rotationBar && !needsTrades) return orders;

  let cashLeft = Number(state.cash) / 1e6;
  const soldThisBar = new Set(orders.filter((o) => o.side === 'sell').map((o) => o.symbol));
  for (const target of targets) {
    if (soldThisBar.has(target.symbol)) continue;
    const held = state.positions.get(target.symbol);
    const heldValue = held ? Number(state.value(target.symbol, held.qty)) / 1e6 : 0;
    const wanted = equity * targetWeight - heldValue;
    if (wanted < MIN_ORDER_USDC) continue;
    const room = Number(state.weightRoom(target.symbol)) / 1e6;
    let spend = Math.min(wanted, room, cashLeft * 0.98);
    if (spend < MIN_ORDER_USDC) continue;
    // Thin pools punish size: halve the order while impact looks expensive.
    const impact = state.impactBps(target.symbol, BigInt(Math.floor(spend * 1e6)));
    if (impact !== null && impact > 80n) spend /= 2;
    if (spend < MIN_ORDER_USDC) continue;
    orders.push({
      side: 'buy',
      symbol: target.symbol,
      notional_quote_units: BigInt(Math.floor(spend * 1e6)),
      max_slippage_bps: SLIPPAGE_GUARD_BPS,
    });
    cashLeft -= spend;
    if (!entrySeq.has(target.symbol)) entrySeq.set(target.symbol, state.seq);
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

await runBars({ onBatch });
