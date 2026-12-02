/**
 * A planned trade: where you'd get in, where you'd give up (the stop) and
 * where you'd take profit (the target). Pure arithmetic over the plan and the
 * bars already on the chart. It describes a plan; it doesn't recommend one.
 */

import { PriceData } from '../types';

export type PositionSide = 'long' | 'short';

export interface PositionPlan {
  side: PositionSide;
  entry: number;
  stop: number;
  target: number;
  /** The bar the plan starts at: an ISO time for intraday bars, 'YYYY-MM-DD' otherwise. */
  entryDate: string;
}

const closeOf = (bar: PriceData) => bar.close ?? bar.price;

/**
 * A first plan from a click: the stop one and a half "typical bar ranges"
 * away, the target twice as far the other way, so it opens at 2 : 1. Using
 * recent bar ranges keeps that sensible on a 1-minute chart and a weekly one.
 */
export const defaultPlan = (side: PositionSide, entry: number, entryDate: string, bars: PriceData[]): PositionPlan => {
  const recent = bars.slice(-14);
  const ranges = recent.map(bar => (bar.high ?? closeOf(bar)) - (bar.low ?? closeOf(bar))).filter(r => r > 0);
  const typical = ranges.length ? ranges.reduce((a, b) => a + b, 0) / ranges.length : entry * 0.01;
  const risk = Math.max(typical * 1.5, entry * 0.001);
  const direction = side === 'long' ? 1 : -1;
  return { side, entry, stop: entry - direction * risk, target: entry + direction * risk * 2, entryDate };
};

/** The smallest gap kept between entry and stop or target, so neither crosses over. */
const minGap = (entry: number) => Math.max(entry * 0.0005, 0.01);

/**
 * The plan after dragging one of its lines. Moving the entry carries the stop
 * and target with it; moving the stop or target can't take it past the entry.
 */
export const movePlanLine = (plan: PositionPlan, line: 'entry' | 'stop' | 'target', price: number): PositionPlan => {
  if (!(price > 0)) return plan;
  if (line === 'entry') {
    const shift = price - plan.entry;
    return { ...plan, entry: price, stop: plan.stop + shift, target: plan.target + shift };
  }
  const gap = minGap(plan.entry);
  // Long: the stop sits below the entry and the target above. Short: the reverse.
  const below = (line === 'stop') === (plan.side === 'long');
  const clamped = below ? Math.min(price, plan.entry - gap) : Math.max(price, plan.entry + gap);
  return { ...plan, [line]: Math.max(clamped, 0.0001) };
};

export interface PlanMetrics {
  riskPerShare: number;
  rewardPerShare: number;
  /** Reward for each dollar risked, e.g. 2 for 2 : 1. */
  ratio: number;
  /** How far the stop and target are from the entry, as fractions. */
  stopPct: number;
  targetPct: number;
  /** Whole shares that keep the loss at the stop within the risk budget. */
  shares: number;
  riskAmount: number;
  rewardAmount: number;
  positionValue: number;
  /** The position as a share of the account, 0–1. */
  positionPct: number;
}

/**
 * What the plan means in dollars: risking `riskPct` of `accountSize` if the
 * stop is hit sets the number of shares, and everything else follows.
 */
export const planMetrics = (plan: PositionPlan, accountSize: number, riskPct: number): PlanMetrics => {
  const riskPerShare = Math.abs(plan.entry - plan.stop);
  const rewardPerShare = Math.abs(plan.target - plan.entry);
  const budget = Math.max(0, accountSize) * Math.max(0, riskPct);
  const shares = riskPerShare > 0 ? Math.floor((budget + 1e-9) / riskPerShare) : 0;
  return {
    riskPerShare,
    rewardPerShare,
    ratio: riskPerShare > 0 ? rewardPerShare / riskPerShare : 0,
    stopPct: riskPerShare / plan.entry,
    targetPct: rewardPerShare / plan.entry,
    shares,
    riskAmount: shares * riskPerShare,
    rewardAmount: shares * rewardPerShare,
    positionValue: shares * plan.entry,
    positionPct: accountSize > 0 ? (shares * plan.entry) / accountSize : 0,
  };
};

export interface PlanOutcome {
  status: 'open' | 'target' | 'stop';
  /** When it was decided, from the bar that decided it. */
  date?: string;
  /** Per share, at the stop or target price (or the latest close while open). */
  resultPerShare: number;
  /** Both were inside one bar, so which came first can't be told from these bars. */
  sameBar?: boolean;
}

/**
 * How the plan would have played out on the bars after its entry: whichever
 * of stop and target the price reached first. When one bar spans both, the
 * stop is assumed first, the cautious reading.
 */
export const planOutcome = (plan: PositionPlan, bars: PriceData[]): PlanOutcome => {
  const startIndex = bars.findIndex(bar => bar.date >= plan.entryDate);
  const direction = plan.side === 'long' ? 1 : -1;
  if (startIndex < 0) return { status: 'open', resultPerShare: 0 };
  for (let i = startIndex + 1; i < bars.length; i++) {
    const bar = bars[i];
    const high = bar.high ?? closeOf(bar);
    const low = bar.low ?? closeOf(bar);
    const hitStop = plan.side === 'long' ? low <= plan.stop : high >= plan.stop;
    const hitTarget = plan.side === 'long' ? high >= plan.target : low <= plan.target;
    if (hitStop) return { status: 'stop', date: bar.date, resultPerShare: direction * (plan.stop - plan.entry), sameBar: hitTarget };
    if (hitTarget) return { status: 'target', date: bar.date, resultPerShare: direction * (plan.target - plan.entry) };
  }
  const last = bars[bars.length - 1];
  return { status: 'open', resultPerShare: direction * (closeOf(last) - plan.entry) };
};

/** A stored plan is used only if it still makes sense. */
export const isValidPlan = (value: unknown): value is PositionPlan => {
  const plan = value as PositionPlan | null;
  if (!plan || (plan.side !== 'long' && plan.side !== 'short') || typeof plan.entryDate !== 'string') return false;
  if (![plan.entry, plan.stop, plan.target].every(n => Number.isFinite(n) && n > 0)) return false;
  return plan.side === 'long' ? plan.stop < plan.entry && plan.entry < plan.target : plan.target < plan.entry && plan.entry < plan.stop;
};
