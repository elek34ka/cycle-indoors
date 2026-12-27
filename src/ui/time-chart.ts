import { dateOf, dayText, type Day } from '../profile/days';
import { el } from './dom';

/**
 * A line chart over days, one axis. The lines are SVG stretched to the
 * width; every label is HTML laid over it in %, so text never stretches and
 * nothing is redrawn on a resize. Colours are CSS tokens, so a theme switch
 * needs no redraw either.
 */
export interface TimeSeries {
  name: string;
  /** the CSS token its line and keys are drawn in */
  color: string;
  values: readonly number[];
}

export interface TimeChart {
  days: readonly Day[];
  series: readonly TimeSeries[];
  /** a value holds until the next day's, instead of sloping to it */
  step?: boolean;
  /** what the axis must reach, e.g. 0 */
  include?: number;
  /** a value in the readout */
  text: (value: number) => string;
  /** after each number on the axis, which shows them as they are */
  unit?: string;
  /** what the chart is, for a screen reader */
  label: string;
}

/** Round axis values around `min`–`max`: the first and last are the axis' ends. */
export function axisTicks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) * 0.1 || 1;
  const rough = span / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  let from = Math.floor(min / step);
  let to = Math.ceil(max / step);
  if (from === to) { from--; to++; }
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}

const SVG = 'http://www.w3.org/2000/svg';

export function timeChart(chart: TimeChart): HTMLElement {
  const { days, series } = chart;
  const all = [...series.flatMap((s) => s.values), ...(chart.include === undefined ? [] : [chart.include])];
  const ticks = axisTicks(Math.min(...all), Math.max(...all));
  const low = ticks[0];
  const high = ticks[ticks.length - 1];
  const x = (i: number) => (days.length > 1 ? (i / (days.length - 1)) * 100 : 50);
  const y = (v: number) => 100 - ((v - low) / (high - low)) * 100;

  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const s of series) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', s.values.map((v, i) => {
      const at = x(i).toFixed(3);
      const to = y(v).toFixed(2);
      if (i === 0) return `M${at},${to}`;
      return chart.step ? `H${at}V${to}` : `L${at},${to}`;
    }).join(''));
    path.style.stroke = `var(${s.color})`;
    svg.append(path);
  }

  const placed = (cls: string, side: 'left' | 'top', percent: number, text = '') => {
    const node = el('span', { class: cls, text });
    node.style[side] = `${percent}%`;
    return node;
  };
  const cursor = el('div', { class: 'chart-cursor', attrs: { hidden: '' } });
  const tip = el('div', { class: 'chart-tip', attrs: { role: 'status', hidden: '' } });
  const plot = el('div', { class: 'chart-plot', attrs: { tabindex: '0', role: 'group', 'aria-label': `${chart.label}. Use the arrow keys to read it day by day.` } }, [
    ...ticks.map((t) => placed(`chart-line${t === 0 ? ' chart-zero' : ''}`, 'top', y(t))),
  ]);
  plot.append(svg, ...ticks.map((t) => placed('chart-y', 'top', y(t), `${String(t).replace('-', '−')}${chart.unit ? ` ${chart.unit}` : ''}`)), ...monthMarks(days).map(([i, text]) => placed('chart-x', 'left', x(i), text)), cursor, tip);

  let at = days.length - 1;
  const read = (i: number) => {
    at = Math.max(0, Math.min(days.length - 1, i));
    cursor.style.left = `${x(at)}%`;
    tip.replaceChildren(el('div', { class: 'chart-tip-day', text: dayText(days[at]) }), ...series.map((s) => el('div', {}, [
      chartKey(s.color), el('strong', { text: chart.text(s.values[at]) }), ` ${s.name}`,
    ])));
    // beside the line, on whichever side has room
    tip.style.left = x(at) < 50 ? `calc(${x(at)}% + 10px)` : '';
    tip.style.right = x(at) < 50 ? '' : `calc(${100 - x(at)}% + 10px)`;
    cursor.hidden = tip.hidden = false;
  };
  const hide = () => { cursor.hidden = tip.hidden = true; };
  const point = (e: Event) => {
    const box = plot.getBoundingClientRect();
    read(Math.round((((e as PointerEvent).clientX - box.left) / box.width) * (days.length - 1)));
  };
  plot.addEventListener('pointermove', point);
  plot.addEventListener('pointerdown', point);
  plot.addEventListener('pointerleave', hide);
  plot.addEventListener('focus', () => { if (tip.hidden) read(at); });
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    read(at + step);
  });
  return el('div', { class: 'chart' }, [plot]);
}

/** A short stroke in a series' colour, beside its name. */
export function chartKey(color: string): HTMLElement {
  const key = el('span', { class: 'chart-key' });
  key.style.background = `var(${color})`;
  return key;
}

/** Where months start, at most about eight of them, clear of the edges; a
 *  range without one gets its first and last day. */
function monthMarks(days: readonly Day[]): [number, string][] {
  const near = (i: number) => i / Math.max(1, days.length - 1);
  const firsts = days.flatMap((d, i) => (d.endsWith('-01') && near(i) > 0.03 && near(i) < 0.97 ? [i] : []));
  if (firsts.length === 0) {
    const text = (d: Day) => dateOf(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return days.length > 1 ? [[0, text(days[0])], [days.length - 1, text(days[days.length - 1])]] : [];
  }
  const every = Math.ceil(firsts.length / 8);
  const long = days.length > 330;
  return firsts.filter((_, n) => n % every === 0).map((i) => [i, dateOf(days[i]).toLocaleDateString(undefined,
    long ? { month: 'short', year: '2-digit' } : { month: 'short' })]);
}
