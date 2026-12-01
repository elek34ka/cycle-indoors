import { downloadBytes } from '../activity/fit-export';
import { fileStamp, hhmmss, int, mmss } from '../core/format';
import { currentTheme, themeEvents } from '../core/theme';
import { hub } from '../devices/hub';
import { powerComparison, type ComparisonResult, type PowerComparison } from '../devices/power-recorder';
import type { CompareStats, Row } from '../devices/power-compare';
import type { Device } from '../devices/types';
import type { Plot } from './elevation-graph';
import { graphPalette } from './graph-palette';
import { secondForX, xForSecond } from './power-compare-plot';
import { clear, el, qs, setText } from './dom';

const INTRO = 'Rides with a trainer and a power meter both connected, and compares their power second by '
  + 'second. Start it, then ride: steady blocks at a few different powers tell you most. It keeps '
  + 'recording if you switch tabs or ride a workout, and it never changes the ride.';
const READING = 'Trainers smooth their power more than meters, so hard efforts show big single-second '
  + 'gaps. The mean difference and the bands are the figures to read.';

const LIVE_REFRESH_MS = 500;
const PADDING = { top: 10, right: 14, bottom: 22, left: 52 };
/** The difference strip's share of the chart's height, below the power lines. */
const DIFF_SHARE = 0.3;
const STRIP_GAP = 14;

const signed = (value: number, places = 0) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(places)}`;
const watts = (value: number | undefined) => (value === undefined ? '--' : `${int(value)} W`);
const diffText = (w: number | undefined, pct: number | undefined) => (w === undefined
  ? '--'
  : `${signed(w)} W${pct === undefined ? '' : ` (${signed(pct, 1)} %)`}`);

function delayText(delay: number): string {
  if (delay === 0) return 'no delay';
  return `trainer ${delay > 0 ? 'lags' : 'leads'} by ${Math.abs(delay)} s`;
}

function figure(label: string): { node: HTMLElement; value: HTMLElement; note: HTMLElement } {
  const value = el('div', { class: 'value', text: '--' });
  const note = el('div', { class: 'note' });
  return { node: el('div', { class: 'compare-figure' }, [el('div', { class: 'label', text: label }), value, note]), value, note };
}

/** The connected devices a comparison can use. */
function candidates(): { trainer: Device | undefined; meters: Device[] } {
  return {
    trainer: hub.connected('trainer')[0],
    meters: hub.connected('power').filter((d) => !d.roles.includes('trainer')),
  };
}

/**
 * The Power comparison panel in Settings: start and stop a test, its live
 * figures, then the result's stats, graph and CSV. The recording itself is
 * `powerComparison`'s, which outlives this panel being out of sight.
 */
export class PowerCompareView {
  private meterField: HTMLElement;
  private meterSelect: HTMLSelectElement;
  private button: HTMLButtonElement;
  private reason: HTMLElement;
  private live: HTMLElement;
  private liveFigures: Record<'elapsed' | 'trainer' | 'meter' | 'diff' | 'mean' | 'seconds', ReturnType<typeof figure>>;
  private result: HTMLElement;
  private heading: HTMLElement;
  private stats: HTMLElement;
  private bands: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private readout: HTMLElement;
  private width = 0;
  private height = 0;
  private hover: number | undefined;

  constructor(host: HTMLElement = qs('#power-compare-panel'), private recorder: PowerComparison = powerComparison) {
    // Built like the Route smoother's Smoothing choice, and only shown when
    // there is a choice to make.
    this.meterSelect = el('select', { class: 'select', id: 'power-compare-meter' }) as HTMLSelectElement;
    this.meterField = el('div', { class: 'field-grid compare-meter' }, [
      el('div', { class: 'field' }, [
        el('label', { text: 'Power meter', attrs: { for: 'power-compare-meter' } }),
        this.meterSelect,
        el('div', { class: 'suffix', text: 'Compared with the trainer; the other meters are left out' }),
      ]),
    ]);
    this.button = el('button', { class: 'btn btn-primary', text: 'Start', on: { click: () => this.toggle() } }) as HTMLButtonElement;
    this.reason = el('span', { class: 'suffix compare-reason' });

    this.liveFigures = {
      elapsed: figure('Elapsed'),
      trainer: figure('Trainer, 3 s'),
      meter: figure('Meter, 3 s'),
      diff: figure('Difference'),
      mean: figure('Mean difference'),
      seconds: figure('Compared'),
    };
    this.live = el('div', { class: 'compare-live' }, Object.values(this.liveFigures).map((f) => f.node));
    this.live.hidden = true;

    this.heading = el('div', { class: 'compare-heading' });
    this.stats = el('div', { class: 'compare-stats' });
    this.bands = el('div', { class: 'compare-bands' });
    this.canvas = el('canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d');
    const chart = el('div', { class: 'compare-chart' }, [this.canvas]);
    this.readout = el('div', { class: 'compare-readout' });
    this.result = el('div', { class: 'compare-result' }, [
      this.heading,
      this.stats,
      el('div', { class: 'compare-legend' }, [
        el('span', { class: 'legend-trainer', text: 'trainer' }),
        el('span', { class: 'legend-meter', text: 'power meter' }),
        el('span', { class: 'legend-diff', text: 'difference (trainer − meter)' }),
      ]),
      chart,
      this.readout,
      this.bands,
      el('div', { class: 'summary-actions' }, [
        el('button', { class: 'btn', text: 'Download CSV', on: { click: () => this.download() } }),
      ]),
    ]);
    this.result.hidden = true;

    clear(host);
    host.append(
      el('h2', { text: 'Power comparison' }),
      el('p', { class: 'hint', text: INTRO }),
      el('p', { class: 'hint', text: READING }),
      this.meterField,
      el('div', { class: 'summary-actions' }, [this.reason, this.button]),
      this.live,
      this.result,
    );

    new ResizeObserver(() => this.resize()).observe(chart);
    this.canvas.addEventListener('pointermove', (e) => this.setHover(e.clientX));
    this.canvas.addEventListener('pointerleave', () => { this.hover = undefined; this.draw(); });

    hub.on('devices', () => this.refreshControls());
    this.recorder.on('change', () => this.render());
    themeEvents.on('change', () => this.draw());
    window.setInterval(() => { if (this.recorder.running) this.refreshLive(); }, LIVE_REFRESH_MS);
    this.render();
  }

  private toggle(): void {
    if (this.recorder.running) { this.recorder.stop(); return; }
    const { trainer, meters } = candidates();
    const meter = meters.find((d) => d.id === this.meterSelect.value) ?? meters[0];
    if (!trainer || !meter) return;
    this.recorder.start(trainer, meter);
  }

  private render(): void {
    this.refreshControls();
    this.live.hidden = !this.recorder.running;
    if (this.recorder.running) this.refreshLive();
    const result = this.recorder.result;
    this.result.hidden = !result;
    this.hover = undefined;
    if (result) this.showResult(result);
  }

  private refreshControls(): void {
    const { trainer, meters } = candidates();
    const chosen = this.meterSelect.value;
    clear(this.meterSelect);
    for (const meter of meters) this.meterSelect.append(el('option', { value: meter.id, text: meter.label }));
    if (meters.some((m) => m.id === chosen)) this.meterSelect.value = chosen;
    this.meterField.hidden = meters.length < 2;

    const running = this.recorder.running;
    setText(this.button, running ? 'Stop' : 'Start');
    this.button.classList.toggle('btn-primary', !running);
    this.meterSelect.disabled = running;
    const missing = !trainer && !meters.length ? 'Connect a trainer and a power meter to compare them.'
      : !trainer ? 'Connect a trainer to compare it with the power meter.'
        : !meters.length ? 'Connect a power meter to compare it with the trainer.'
          : '';
    this.button.disabled = !running && missing !== '';
    setText(this.reason, running ? '' : missing);
  }

  private refreshLive(): void {
    const live = this.recorder.live();
    if (!live) return;
    const f = this.liveFigures;
    setText(f.elapsed.value, hhmmss(live.elapsed));
    setText(f.trainer.value, watts(live.trainer));
    setText(f.trainer.note, live.trainerLabel);
    setText(f.meter.value, watts(live.meter));
    setText(f.meter.note, live.meterLabel);
    setText(f.diff.value, diffText(live.diff, live.diffPct));
    setText(f.mean.value, live.meanDiff === undefined ? '--' : `${signed(live.meanDiff, 1)} W`);
    setText(f.seconds.value, `${live.seconds} s`);
  }

  private showResult(result: ComparisonResult): void {
    setText(this.heading, `${result.trainerLabel} vs ${result.meterLabel} · ${hhmmss(result.seconds)}`);
    clear(this.stats);
    clear(this.bands);
    const stats = result.stats;
    if (!stats) {
      this.stats.append(el('p', {
        class: 'compare-empty',
        text: 'Not enough data: fewer than 30 seconds had power from both devices. Ride a little longer next time.',
      }));
      this.bands.hidden = true;
    } else {
      this.fillStats(stats);
      this.bands.hidden = stats.bands.length === 0;
      if (stats.bands.length) {
        this.bands.append(
          el('div', { class: 'th', text: 'Meter power' }),
          el('div', { class: 'th', text: 'Time' }),
          el('div', { class: 'th', text: 'Difference' }),
        );
        for (const band of stats.bands) {
          this.bands.append(
            el('div', { class: 'band', text: `${band.from}–${band.to} W` }),
            el('div', { class: 'num', text: mmss(band.seconds) }),
            el('div', { class: 'num', text: diffText(band.meanDiff, band.meanDiffPct) }),
          );
        }
      }
    }
    this.draw();
  }

  private fillStats(s: CompareStats): void {
    const add = (label: string, value: string, note = '') => {
      const f = figure(label);
      setText(f.value, value);
      setText(f.note, note);
      this.stats.append(f.node);
    };
    add('Compared', mmss(s.seconds), `${s.seconds} s`);
    add('Trainer average', watts(s.avgTrainer));
    add('Meter average', watts(s.avgMeter));
    add('Mean difference', diffText(s.meanDiff, s.meanDiffPct), 'trainer − meter');
    add('Mean absolute', `${s.meanAbsDiff.toFixed(1)} W`,
      s.meanAbsDiffPct === undefined ? '' : `${s.meanAbsDiffPct.toFixed(1)} %`);
    add('Delay', delayText(s.delay), 'stats allow for it');
    add('Fit', s.slope === undefined ? '--' : `× ${s.slope.toFixed(3)}`,
      `${signed(s.offset, 1)} W offset`);
  }

  private download(): void {
    const result = this.recorder.result;
    if (!result) return;
    downloadBytes(new TextEncoder().encode(result.csv), `cycle-indoors-power-${fileStamp(result.startedAt)}.csv`);
  }

  // ---- the graph -----------------------------------------------------------

  private resize(): void {
    const parent = this.canvas.parentElement ?? this.canvas;
    const dpr = window.devicePixelRatio || 1;
    this.width = parent.clientWidth;
    this.height = parent.clientHeight;
    this.canvas.width = Math.max(1, Math.floor(this.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(this.height * dpr));
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  /** The power lines above, the difference strip below; both share x. */
  private plots(): { power: Plot; diff: Plot } {
    const x = PADDING.left;
    const w = Math.max(10, this.width - PADDING.left - PADDING.right);
    const inner = Math.max(30, this.height - PADDING.top - PADDING.bottom - STRIP_GAP);
    const diffH = Math.round(inner * DIFF_SHARE);
    const power = { x, y: PADDING.top, w, h: inner - diffH };
    return { power, diff: { x, y: power.y + power.h + STRIP_GAP, w, h: diffH } };
  }

  private setHover(clientX: number): void {
    const result = this.recorder.result;
    if (!result) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / (rect.width || 1)) * this.width;
    this.hover = secondForX(x, this.plots().power, result.rows.length);
    this.draw();
  }

  private draw(): void {
    const ctx = this.ctx;
    const result = this.recorder.result;
    if (!ctx || this.width === 0) return;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!result || result.rows.length === 0) { setText(this.readout, ''); return; }

    const c = graphPalette(currentTheme());
    const rows = result.rows;
    const n = rows.length;
    const { power, diff } = this.plots();
    const xOf = (t: number) => xForSecond(t, power, n);

    const top = Math.max(50, Math.ceil(Math.max(0, ...rows.map((r) => Math.max(r.trainer ?? 0, r.meter ?? 0))) / 50) * 50);
    const yPower = (w: number) => power.y + power.h - (Math.min(w, top) / top) * power.h;
    const diffs = rows.map((r) => differenceOf(r));
    const span = Math.max(10, Math.ceil(Math.max(0, ...diffs.map((d) => Math.abs(d ?? 0))) / 10) * 10);
    const yDiff = (d: number) => diff.y + diff.h / 2 - (Math.max(-span, Math.min(span, d)) / span) * (diff.h / 2);

    // grid: the power axis halfway, and the difference strip's zero
    ctx.lineWidth = 1;
    ctx.strokeStyle = c.grid;
    for (const y of [yPower(top / 2), yDiff(0)]) {
      ctx.beginPath();
      ctx.moveTo(power.x, y);
      ctx.lineTo(power.x + power.w, y);
      ctx.stroke();
    }

    line(ctx, rows.map((r) => r.meter), xOf, yPower, c.compareMeter, 1.5);
    line(ctx, rows.map((r) => r.trainer), xOf, yPower, c.compareTrainer, 1.5);
    line(ctx, diffs, xOf, yDiff, c.readoutDim, 1);

    ctx.font = '12px ui-monospace, Menlo, monospace';
    ctx.fillStyle = c.axisLabel;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${top} W`, power.x - 6, power.y + 4);
    ctx.fillText('0 W', power.x - 6, power.y + power.h - 4);
    ctx.fillText(`+${span}`, power.x - 6, diff.y + 4);
    ctx.fillText(`−${span}`, power.x - 6, diff.y + diff.h - 4);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('0', power.x, diff.y + diff.h + 16);
    ctx.fillText(mmss(n), power.x + power.w - 18, diff.y + diff.h + 16);

    const t = this.hover;
    if (t === undefined || !rows[t]) { setText(this.readout, ''); return; }
    const x = xOf(t);
    ctx.strokeStyle = c.smootherCursor;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, power.y);
    ctx.lineTo(x, diff.y + diff.h);
    ctx.stroke();
    ctx.setLineDash([]);
    const row = rows[t];
    const d = diffs[t];
    setText(this.readout, `${mmss(t)}  ·  trainer ${watts(row.trainer)}  ·  meter ${watts(row.meter)}`
      + `  ·  ${d === undefined ? 'not compared' : `${signed(d)} W`}`);
  }
}

/** A row's difference, only where it counts towards the comparison. */
function differenceOf(row: Row): number | undefined {
  if (row.trainer === undefined || row.meter === undefined) return undefined;
  if (row.trainer === 0 && row.meter === 0) return undefined;
  return row.trainer - row.meter;
}

/** One trace, broken wherever a second has no value. */
function line(
  ctx: CanvasRenderingContext2D, values: (number | undefined)[],
  xOf: (t: number) => number, yOf: (v: number) => number, color: string, width: number,
): void {
  ctx.beginPath();
  let drawing = false;
  values.forEach((v, t) => {
    if (v === undefined) { drawing = false; return; }
    if (drawing) ctx.lineTo(xOf(t), yOf(v));
    else { ctx.moveTo(xOf(t), yOf(v)); drawing = true; }
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}
