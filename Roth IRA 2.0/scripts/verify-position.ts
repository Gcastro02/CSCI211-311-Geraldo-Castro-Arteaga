/**
 * Checks for the position / risk-reward tool's arithmetic.
 * Run with:  npm run verify:position
 */

import { PositionPlan, defaultPlan, isValidPlan, movePlanLine, planMetrics, planOutcome } from '../src/lib/positionPlan';
import { PriceData } from '../src/types';

let passed = 0;
let failed = 0;

const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    passed++;
    console.log(`ok   ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail ? `  — ${detail}` : ''}`);
  }
};

const near = (a: number, b: number, t = 1e-9) => Math.abs(a - b) < t;
const bar = (date: string, low: number, high: number, close = (low + high) / 2): PriceData => ({ date, price: close, open: close, high, low, close });

const long: PositionPlan = { side: 'long', entry: 100, stop: 95, target: 110, entryDate: '2026-11-02' };
const short: PositionPlan = { side: 'short', entry: 100, stop: 105, target: 90, entryDate: '2026-11-02' };

// The numbers
{
  const m = planMetrics(long, 10_000, 0.01);
  check('metrics: risk and reward per share', m.riskPerShare === 5 && m.rewardPerShare === 10);
  check('metrics: the ratio', m.ratio === 2);
  check('metrics: distances as percentages', near(m.stopPct, 0.05) && near(m.targetPct, 0.1));
  check('metrics: risking 1% of $10,000 at $5 a share is 20 shares', m.shares === 20);
  check('metrics: and loses $100 at the stop, gains $200 at the target', m.riskAmount === 100 && m.rewardAmount === 200);
  check('metrics: the position is $2,000, 20% of the account', m.positionValue === 2000 && near(m.positionPct, 0.2));
  check('metrics: shares are whole, rounding down', planMetrics(long, 10_000, 0.0123).shares === 24);
  check('metrics: a short works the same way round', planMetrics(short, 10_000, 0.01).shares === 20 && planMetrics(short, 10_000, 0.01).ratio === 2);
  check('metrics: no account means no shares', planMetrics(long, 0, 0.01).shares === 0 && planMetrics(long, 0, 0.01).positionPct === 0);
}

// Dragging
{
  const moved = movePlanLine(long, 'entry', 102);
  check('drag: moving the entry carries the stop and target', moved.entry === 102 && moved.stop === 97 && moved.target === 112);
  check('drag: a long stop can’t go above the entry', movePlanLine(long, 'stop', 120).stop < 100);
  check('drag: a long target can’t go below the entry', movePlanLine(long, 'target', 80).target > 100);
  check('drag: a short stop can’t go below the entry', movePlanLine(short, 'stop', 50).stop > 100);
  check('drag: a short target can’t go above the entry', movePlanLine(short, 'target', 150).target < 100);
  check('drag: an ordinary move goes where it’s put', movePlanLine(long, 'stop', 93).stop === 93 && movePlanLine(long, 'target', 115).target === 115);
  check('drag: nonsense changes nothing', movePlanLine(long, 'stop', NaN) === long);
}

// A first plan
{
  const bars = Array.from({ length: 20 }, (_, i) => bar(`2026-10-${String(i + 1).padStart(2, '0')}`, 99, 101));
  const plan = defaultPlan('long', 100, '2026-10-20', bars);
  check('default: a 2 : 1 long, the stop 1.5 typical ranges below', near(plan.stop, 97) && near(plan.target, 106));
  const s = defaultPlan('short', 100, '2026-10-20', bars);
  check('default: a short puts the stop above and target below', s.stop > 100 && s.target < 100 && near(planMetrics(s, 1, 1).ratio, 2));
  check('default: still sensible with no ranges to go on', isValidPlan(defaultPlan('long', 50, '2026-10-20', [])));
}

// How it played out
{
  const bars = [bar('2026-10-30', 98, 102), bar('2026-11-02', 99, 101), bar('2026-11-03', 97, 104), bar('2026-11-04', 103, 111), bar('2026-11-05', 92, 108)];
  const won = planOutcome(long, bars);
  check('outcome: the target was reached first', won.status === 'target' && won.date === '2026-11-04' && won.resultPerShare === 10);
  check('outcome: bars before the entry don’t count', planOutcome({ ...long, stop: 98.5 }, [bar('2026-11-01', 90, 120), ...bars.slice(1)]).date !== '2026-11-01');
  const lost = planOutcome({ ...long, stop: 97.5 }, bars);
  check('outcome: the stop was hit first', lost.status === 'stop' && lost.date === '2026-11-03' && lost.resultPerShare === -2.5);
  const both = planOutcome({ ...long, stop: 93, target: 107 }, [bar('2026-11-02', 99, 101), bar('2026-11-03', 92, 108)]);
  check('outcome: one bar spanning both counts as the stop, and says so', both.status === 'stop' && both.sameBar === true);
  const open = planOutcome(long, [bar('2026-11-02', 99, 101), bar('2026-11-03', 98, 102, 101.5)]);
  check('outcome: neither reached is still open, at the latest close', open.status === 'open' && open.resultPerShare === 1.5);
  check('outcome: a short wins when the price falls to the target', planOutcome(short, [bar('2026-11-02', 99, 101), bar('2026-11-03', 89, 101)]).status === 'target');
  check('outcome: an entry after the last bar is open', planOutcome({ ...long, entryDate: '2027-01-01' }, bars).status === 'open');
}

// Saved plans
check('saved: a sensible plan is kept', isValidPlan(long) && isValidPlan(short));
check('saved: an upside-down plan is dropped', !isValidPlan({ ...long, stop: 105 }) && !isValidPlan({ ...short, target: 110 }));
check('saved: damage is dropped', !isValidPlan(null) && !isValidPlan({ ...long, entry: -1 }) && !isValidPlan({ ...long, side: 'up' }));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
