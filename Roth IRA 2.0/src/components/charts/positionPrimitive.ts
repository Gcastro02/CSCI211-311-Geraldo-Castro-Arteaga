import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { PositionPlan } from '../../lib/positionPlan';

/** The drawing surface the chart hands a renderer (fancy-canvas's, via the library). */
type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface PositionColors {
  up: string;
  down: string;
  ink: string;
  muted: string;
  canvas: string;
}

/** Where each line of the plan is on screen, in CSS pixels; null when off the chart. */
export interface PositionGeometry {
  left: number;
  right: number;
  entry: number;
  stop: number;
  target: number;
}

const withAlpha = (hex: string, alpha: number) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

/**
 * The long/short position drawn on the chart: a green zone from the entry to
 * the target and a red one to the stop, starting at the entry bar and running
 * to the right edge, each line labelled. Positions are worked out at draw time
 * from the chart's own scales, so it follows every scroll and zoom.
 */
export class PositionPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  plan: PositionPlan | null = null;
  /** The bar index the plan starts at. */
  startIndex = 0;
  colors: PositionColors = { up: '#5bb974', down: '#f28b82', ink: '#e6e8eb', muted: '#8f97a3', canvas: '#0f1115' };
  formatPrice: (value: number) => string = value => value.toFixed(2);
  /** The line being dragged or hovered, drawn heavier. */
  active: 'entry' | 'stop' | 'target' | null = null;

  attached(param: SeriesAttachedParameter<Time>) {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<SeriesType>;
    this.requestUpdate = param.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  update() {
    this.requestUpdate?.();
  }

  geometry(): PositionGeometry | null {
    if (!this.plan || !this.chart || !this.series) return null;
    const left = this.chart.timeScale().logicalToCoordinate(this.startIndex as Logical);
    const width = this.chart.timeScale().width();
    const entry = this.series.priceToCoordinate(this.plan.entry);
    const stop = this.series.priceToCoordinate(this.plan.stop);
    const target = this.series.priceToCoordinate(this.plan.target);
    if (left === null || entry === null || stop === null || target === null) return null;
    return { left: Math.max(0, left), right: width, entry, stop, target };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [{ renderer: () => this.renderer() }];
  }

  private renderer(): IPrimitivePaneRenderer {
    return {
      draw: (target: DrawTarget) => {
        const g = this.geometry();
        const plan = this.plan;
        if (!g || !plan || g.left >= g.right) return;
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const { up, down, ink, canvas } = this.colors;
          const width = g.right - g.left;
          const zone = (from: number, to: number, color: string) => {
            ctx.fillStyle = withAlpha(color, 0.16);
            ctx.fillRect(g.left, Math.min(from, to), width, Math.abs(to - from));
          };
          zone(g.entry, g.target, up);
          zone(g.entry, g.stop, down);

          const line = (y: number, color: string, name: 'entry' | 'stop' | 'target') => {
            ctx.strokeStyle = color;
            ctx.lineWidth = this.active === name ? 2 : 1;
            ctx.setLineDash(name === 'entry' ? [] : [5, 4]);
            ctx.beginPath();
            ctx.moveTo(g.left, Math.round(y) + 0.5);
            ctx.lineTo(g.right, Math.round(y) + 0.5);
            ctx.stroke();
            ctx.setLineDash([]);
          };
          line(g.target, up, 'target');
          line(g.stop, down, 'stop');
          line(g.entry, ink, 'entry');

          const pct = (price: number) => {
            const change = (price / plan.entry - 1) * 100;
            return `${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(2)}%`;
          };
          const risk = Math.abs(plan.entry - plan.stop);
          const ratio = risk > 0 ? Math.abs(plan.target - plan.entry) / risk : 0;
          const label = (y: number, text: string, background: string, foreground: string, below: boolean) => {
            ctx.font = '500 11px "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif';
            const textWidth = ctx.measureText(text).width;
            const x = Math.min(g.left + 8, g.right - textWidth - 16);
            const top = below ? y + 3 : y - 19;
            ctx.fillStyle = background;
            ctx.beginPath();
            ctx.roundRect(x, top, textWidth + 12, 16, 3);
            ctx.fill();
            ctx.fillStyle = foreground;
            ctx.textBaseline = 'middle';
            ctx.fillText(text, x + 6, top + 8.5);
          };
          // Each label sits inside its own zone: target and entry in the green, stop in the red.
          const targetAbove = g.target < g.entry;
          label(g.target, `Target ${this.formatPrice(plan.target)} (${pct(plan.target)})`, up, canvas, targetAbove);
          label(g.stop, `Stop ${this.formatPrice(plan.stop)} (${pct(plan.stop)})`, down, canvas, !targetAbove);
          label(g.entry, `${plan.side === 'long' ? 'Long' : 'Short'} ${this.formatPrice(plan.entry)} · ${ratio.toFixed(2)} : 1`, ink, canvas, !targetAbove);
        });
      },
    };
  }
}
