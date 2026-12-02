import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { ExperienceLevel, PriceData } from '../../types';
import { PositionPlan, movePlanLine, planMetrics, planOutcome } from '../../lib/positionPlan';
import { cn } from '../../lib/utils';

interface PositionPanelProps {
  plan: PositionPlan;
  onChange: (plan: PositionPlan) => void;
  onRemove: () => void;
  bars: PriceData[];
  /** Total portfolio value, the starting point for sizing. */
  accountSize: number;
  riskPct: number;
  onRiskPctChange: (riskPct: number) => void;
  level: ExperienceLevel;
  formatCurrency: (amount: number) => string;
  formatDate: (date: string) => string;
}

const fieldClass = 'h-9 w-full rounded-md border border-edge bg-canvas px-2 text-right text-sm tabular-nums text-ink focus:border-accent focus:outline-none';

/** A number box that edits a plan price without fighting the user's typing. */
function PriceField({ id, label, value, onCommit, tone }: { id: string; label: string; value: number; onCommit: (n: number) => void; tone?: string }) {
  const [draft, setDraft] = useState(value.toFixed(2));
  useEffect(() => { setDraft(value.toFixed(2)); }, [value]);
  const commit = () => {
    const n = parseFloat(draft);
    if (Number.isFinite(n) && n > 0) onCommit(n);
    else setDraft(value.toFixed(2));
  };
  return (
    <div className="grid grid-cols-[1fr_110px] items-center gap-2">
      <label htmlFor={id} className={cn('text-sm', tone ?? 'text-ink-2')}>{label}</label>
      <input
        id={id}
        type="number"
        step="any"
        min="0"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') commit(); }}
        className={fieldClass}
      />
    </div>
  );
}

/**
 * What a planned trade means in dollars, and how it would have played out on
 * the bars since its entry. Describes the plan; it doesn't say whether to make it.
 */
export function PositionPanel({ plan, onChange, onRemove, bars, accountSize, riskPct, onRiskPctChange, level, formatCurrency, formatDate }: PositionPanelProps) {
  const [account, setAccount] = useState(() => String(Math.round(accountSize > 0 ? accountSize : 10_000)));
  const size = parseFloat(account) > 0 ? parseFloat(account) : 0;
  const m = planMetrics(plan, size, riskPct);
  const outcome = planOutcome(plan, bars);
  const pct = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
  const beginner = level === 'BEGINNER';
  const explains = level !== 'ADVANCED';

  return (
    <section aria-labelledby="position-heading" className="rounded-lg border border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id="position-heading" className="text-sm font-semibold">
          {plan.side === 'long' ? 'Long' : 'Short'} position plan
        </h2>
        <button type="button" onClick={onRemove} aria-label="Remove the position plan" className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink">
          <X className="h-4 w-4" />
        </button>
      </div>
      {explains && (
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Drag the lines on the chart, or type prices here. {plan.side === 'short' && 'A short profits if the price falls. '}
          Planning only: nothing is bought or sold.
        </p>
      )}

      <div className="mt-3 space-y-2">
        <PriceField id="plan-target" label="Target" value={plan.target} onCommit={n => onChange(movePlanLine(plan, 'target', n))} tone="text-up" />
        <PriceField id="plan-entry" label="Entry" value={plan.entry} onCommit={n => onChange(movePlanLine(plan, 'entry', n))} />
        <PriceField id="plan-stop" label="Stop" value={plan.stop} onCommit={n => onChange(movePlanLine(plan, 'stop', n))} tone="text-down" />
      </div>

      <p className="mt-3 text-2xl font-medium tabular-nums">
        {m.ratio.toFixed(2)} <span className="text-base text-muted">: 1</span>
        <span className="ml-2 text-xs font-normal text-muted">reward to risk</span>
      </p>
      {beginner && (
        <p className="mt-1 text-xs leading-relaxed text-ink-2">
          For every {formatCurrency(1)} you could lose, the plan aims to make {formatCurrency(m.ratio)}. Many traders look for
          at least 2 : 1, so one win can cover two losses.
        </p>
      )}

      <dl className="mt-3 text-sm">
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Risk a share</dt><dd className="tabular-nums text-down">{formatCurrency(m.riskPerShare)} ({pct(m.stopPct)})</dd></div>
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Reward a share</dt><dd className="tabular-nums text-up">{formatCurrency(m.rewardPerShare)} ({pct(m.targetPct)})</dd></div>
      </dl>

      <h3 className="mt-4 text-xs font-medium uppercase tracking-wide text-muted">Size it</h3>
      <div className="mt-2 space-y-2">
        <div className="grid grid-cols-[1fr_110px] items-center gap-2">
          <label htmlFor="plan-account" className="text-sm text-ink-2">Account</label>
          <input id="plan-account" type="number" min="0" step="100" value={account} onChange={e => setAccount(e.target.value)} className={fieldClass} />
        </div>
        <div className="grid grid-cols-[1fr_110px] items-center gap-2">
          <label htmlFor="plan-risk" className="text-sm text-ink-2">Risk per trade</label>
          <select id="plan-risk" value={riskPct} onChange={e => onRiskPctChange(Number(e.target.value))} className={fieldClass}>
            {[0.005, 0.01, 0.02, 0.03, 0.05].map(r => <option key={r} value={r}>{(r * 100).toFixed(r < 0.01 ? 1 : 0)}%</option>)}
          </select>
        </div>
      </div>
      <dl className="mt-2 text-sm">
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Shares</dt><dd className="font-medium tabular-nums">{m.shares.toLocaleString()}</dd></div>
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Position</dt><dd className="tabular-nums">{formatCurrency(m.positionValue)} <span className="text-muted">({pct(m.positionPct)})</span></dd></div>
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Lose at the stop</dt><dd className="tabular-nums text-down">−{formatCurrency(m.riskAmount)}</dd></div>
        <div className="flex justify-between border-t border-line-soft py-1.5"><dt className="text-ink-2">Gain at the target</dt><dd className="tabular-nums text-up">+{formatCurrency(m.rewardAmount)}</dd></div>
      </dl>
      {m.shares === 0 ? (
        <p className="mt-2 text-xs text-warn-ink">The stop is too far away to buy even one share within that risk. Move it closer or risk more.</p>
      ) : m.positionPct > 1 ? (
        <p className="mt-2 text-xs text-warn-ink">That’s more than the whole account, which would need borrowed money. A wider stop means fewer shares.</p>
      ) : beginner ? (
        <p className="mt-2 text-xs leading-relaxed text-ink-2">
          Sizing by risk means deciding first how much you’d accept losing — here {formatCurrency(m.riskAmount)} — and buying only as many shares as keeps the loss at the stop to that.
        </p>
      ) : null}

      <div className={cn('mt-4 rounded-md px-3 py-2 text-sm', outcome.status === 'target' ? 'bg-accent-tint' : outcome.status === 'stop' ? 'bg-note' : 'bg-surface')}>
        {outcome.status === 'target' ? (
          <p><span className="font-medium text-up">Target reached</span> {outcome.date && `on ${formatDate(outcome.date)}`}: +{formatCurrency(outcome.resultPerShare)} a share{m.shares ? `, +${formatCurrency(outcome.resultPerShare * m.shares)} at this size` : ''}.</p>
        ) : outcome.status === 'stop' ? (
          <p>
            <span className="font-medium text-down">Stop hit</span> {outcome.date && `on ${formatDate(outcome.date)}`}: −{formatCurrency(Math.abs(outcome.resultPerShare))} a share{m.shares ? `, −${formatCurrency(Math.abs(outcome.resultPerShare) * m.shares)} at this size` : ''}.
            {outcome.sameBar && <span className="block text-xs text-muted">One bar reached both; the stop is assumed first. A smaller bar size can show which came first.</span>}
          </p>
        ) : (
          <p className="text-ink-2">Still open: {outcome.resultPerShare >= 0 ? '+' : '−'}{formatCurrency(Math.abs(outcome.resultPerShare))} a share at the latest price.</p>
        )}
      </div>
    </section>
  );
}
