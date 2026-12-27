import { hhmmss } from '../core/format';
import type { RideLogEntry } from '../library/db';
import { rideTitle } from '../library/source';
import { dayOf, dayText } from '../profile/days';
import { personalRecords, type RecordKey } from '../profile/history';
import { FITNESS_DAYS, recentLoad, trainingLoad, type LoadDay } from '../profile/load';
import { el } from './dom';
import { chartKey, timeChart } from './time-chart';

const whole = (v: number) => String(Math.round(v)).replace('-', '−');

const LOAD_SERIES: { key: 'fitness' | 'fatigue' | 'form'; name: string; color: string; hint: string }[] = [
  { key: 'fitness', name: 'Fitness', color: '--load-fitness', hint: 'average daily TSS over about 6 weeks' },
  { key: 'fatigue', name: 'Fatigue', color: '--load-fatigue', hint: 'the same over about a week' },
  { key: 'form', name: 'Form', color: '--load-form', hint: 'fitness less fatigue: above zero is fresh' },
];

/** Today's fitness, fatigue and form, and their last 6 months. */
export function loadPanel(rides: readonly RideLogEntry[], now: number): Node[] {
  const load = trainingLoad(rides, now);
  const today: LoadDay | undefined = load[load.length - 1];
  if (!today) return [el('p', { class: 'empty', text: 'The graph starts with your first ride.' })];
  const shown = recentLoad(load, now);
  return [
    // the legend, and today's values with it
    el('div', { class: 'load-now' }, LOAD_SERIES.map((s) => el('div', { class: 'load-value', dataset: { load: s.key } }, [
      el('div', { class: 'load-name' }, [chartKey(s.color), s.name]),
      el('strong', { text: whole(today[s.key]) }),
      el('div', { class: 'suffix', text: s.hint }),
    ]))),
    timeChart({
      days: shown.map((d) => d.day),
      series: LOAD_SERIES.map((s) => ({ name: s.name.toLowerCase(), color: s.color, values: shown.map((d) => d[s.key]) })),
      include: 0,
      text: whole,
      label: 'Fitness, fatigue and form over time',
    }),
    el('p', { class: 'chart-note', text: 'Counts only rides logged in this app.' }),
    ...(load.length - 1 < FITNESS_DAYS
      ? [el('p', { class: 'chart-note load-building', text: `Fitness is still building up: it reads low for the first ${FITNESS_DAYS} days.` })] : []),
  ];
}

const RECORDS: Record<RecordKey, { label: string; text: (v: number) => string }> = {
  duration: { label: 'Longest time', text: hhmmss },
  distance: { label: 'Longest distance', text: (v) => `${(v / 1000).toFixed(1)} km` },
  ascent: { label: 'Most ascent', text: (v) => `${Math.round(v)} m` },
  tss: { label: 'Highest TSS', text: whole },
  best5: { label: 'Best 5 min', text: (v) => `${v} W` },
  best20: { label: 'Best 20 min', text: (v) => `${v} W` },
};

/** The rider's records, each opening its ride. */
export function recordsPanel(rides: readonly RideLogEntry[], open: (startedAt: number) => void): Node[] {
  const records = personalRecords(rides);
  if (records.length === 0) return [el('p', { class: 'empty', text: 'No records yet.' })];
  return [
    el('div', { class: 'records' }, records.map(({ key, value, ride }) => el('button', {
      type: 'button', class: 'record', dataset: { record: key }, title: `Show ${rideTitle(ride)}`,
      on: { click: () => open(ride.startedAt) },
    }, [
      el('span', { class: 'record-label', text: RECORDS[key].label }),
      el('strong', { text: RECORDS[key].text(value) }),
      el('span', { class: 'record-day', text: dayText(dayOf(ride.startedAt)) }),
    ]))),
    ...(records.some((r) => r.key === 'best5') ? []
      : [el('p', { class: 'chart-note records-note', text: 'Best 5 and 20 min power start with new rides: earlier ones kept no second-by-second data.' })]),
  ];
}
