import { RECORDED, settings, type Settings } from '../core/settings';
import { addDays, dayOf, type Day } from '../profile/days';
import { recordChange, type HistoryEntry } from '../profile/rider-history';
import { el, setText } from './dom';
import { buildNumberFields, type FieldSpec } from './number-fields';
import { timeChart } from './time-chart';
import { buildZoneEditor } from './zone-editor';

const FIELDS: FieldSpec[] = [
  { key: 'ftp', label: 'FTP', min: 50, max: 600, suffix: 'watts — every % target is derived from this' },
  { key: 'hrMax', label: 'Max heart rate', min: 100, max: 230, suffix: 'bpm — used for HR zones' },
  { key: 'riderWeight', label: 'Rider weight', min: 30, max: 160, step: 0.5, suffix: 'kg' },
  { key: 'bikeWeight', label: 'Bike weight', min: 3, max: 25, step: 0.1, suffix: 'kg' },
];

/** Saves a field, and records it when it is FTP or weight. Here and not in
 *  `settings.patch`: a restored backup patches FTP too and is no change. */
function save(key: keyof Settings, value: number): void {
  const history = key === 'ftp' || key === 'riderWeight' ? RECORDED[key] : undefined;
  settings.patch({
    [key]: value,
    ...(history ? { [history]: recordChange(settings.current[history], dayOf(Date.now()), value) } : {}),
  } as Partial<Settings>);
}

/** One value over time, holding from each change to the next, up to today. */
function historyChart(name: string, unit: string, color: string, history: readonly HistoryEntry[], today: Day): HTMLElement {
  const box = el('div', { class: 'rider-history', dataset: { history: name } }, [el('div', { class: 'panel-head', text: name })]);
  if (history.length < 2) {
    box.append(el('p', { class: 'chart-note', text: `Changes are recorded from now on. The graph starts with your next change of ${name}.` }));
    return box;
  }
  const days: Day[] = [];
  const values: number[] = [];
  let at = 0;
  const last = history[history.length - 1].day;
  for (let day = history[0].day; day <= (today > last ? today : last); day = addDays(day, 1)) {
    if (history[at + 1]?.day === day) at++;
    days.push(day);
    values.push(history[at].value);
  }
  box.append(timeChart({
    days, series: [{ name, color, values }], step: true, unit, text: (v) => `${Number(v.toFixed(1))} ${unit}`, label: `${name} over time`,
  }));
  return box;
}

/** The rider's own numbers and zones, edited on the Profile tab. */
export function buildRiderData(host: HTMLElement): void {
  const ratio = el('strong', { class: 'rider-wkg' });
  const show = () => setText(ratio, `${(settings.current.ftp / settings.current.riderWeight).toFixed(2)} W/kg`);
  show();
  settings.on('change', show);

  const charts = el('div', { class: 'rider-histories' });
  let drawn = '';
  const draw = () => {
    const { ftpHistory, weightHistory } = settings.current;
    const today = dayOf(Date.now());
    const key = JSON.stringify([ftpHistory, weightHistory, today]);
    if (key === drawn) return; // most settings changes are about something else
    drawn = key;
    charts.replaceChildren(
      historyChart('FTP', 'W', '--load-fitness', ftpHistory, today),
      historyChart('weight', 'kg', '--load-fitness', weightHistory, today),
    );
  };
  draw();
  settings.on('change', draw);
  host.append(
    el('h2', { text: 'Rider' }),
    el('p', { class: 'hint' }, ['FTP to weight: ', ratio]),
    buildNumberFields(FIELDS, save),
    buildZoneEditor(),
    el('h2', { text: 'FTP and weight history' }),
    charts,
  );
}
