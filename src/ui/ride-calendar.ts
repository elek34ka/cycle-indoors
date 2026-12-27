import { hhmmss } from '../core/format';
import type { RideLogEntry } from '../library/db';
import { dateOf, dayText, type Day } from '../profile/days';
import { calendarWeeks, earlierYears, type CalendarDay, type CalendarRange } from '../profile/history';
import { clear, el } from './dom';

const SHADES = ['none', 'under 30 min', '30 to 60 min', '60 to 90 min', '90 min or more'];

/** "3 May 2026: 2 rides, 1:05:00" */
const label = (d: CalendarDay) =>
  `${dayText(d.day)}: ${d.rides === 0 ? 'no rides' : `${d.rides} ${d.rides === 1 ? 'ride' : 'rides'}, ${hhmmss(d.seconds)}`}`;

/**
 * A square per day, a column per week, darker for more ride time. Only days
 * with rides are buttons, so the keyboard does not stop at every empty one.
 */
export class RideCalendar {
  private range: CalendarRange = 'recent';
  private selected: Day | undefined;
  private rides: readonly RideLogEntry[] = [];
  private now = Date.now();
  private readonly years = el('div', { class: 'toggle cal-years', attrs: { role: 'group', 'aria-label': 'Period' } });
  private readonly grid = el('div', { class: 'cal-grid' });
  private readonly scroller = el('div', { class: 'cal-scroll' }, [this.grid]);

  constructor(host: HTMLElement, private readonly onSelect: (day: Day | undefined) => void) {
    host.append(this.years, this.scroller, el('div', { class: 'cal-legend' }, [
      el('span', { text: 'Ride time:' }),
      ...SHADES.map((text, i) => el('span', { class: 'cal-key' }, [
        el('span', { class: 'cal-day', dataset: { shade: String(i) } }), text,
      ])),
    ]));
  }

  update(rides: readonly RideLogEntry[], now: number): void {
    this.rides = rides;
    this.now = now;
    const years = earlierYears(rides, now);
    if (this.range !== 'recent' && !years.includes(this.range)) this.range = 'recent';
    clear(this.years);
    this.years.hidden = years.length === 0;
    for (const range of ['recent', ...years] as CalendarRange[]) {
      this.years.append(el('button', {
        type: 'button', text: range === 'recent' ? 'Last 12 months' : String(range), dataset: { range: String(range) },
        class: range === this.range ? 'on' : '', attrs: { 'aria-pressed': String(range === this.range) },
        on: { click: () => { this.range = range; this.update(this.rides, this.now); this.showLatest(); } },
      }));
    }
    this.draw();
  }

  /** Marks a day, or none. Does not call back. */
  select(day: Day | undefined): void {
    this.selected = day;
    for (const node of Array.from(this.grid.querySelectorAll<HTMLElement>('button.cal-day'))) {
      node.setAttribute('aria-pressed', String(node.dataset.day === day));
    }
  }

  /** On a narrow screen the calendar scrolls: start at the newest week. */
  showLatest(): void {
    this.scroller.scrollLeft = this.range === 'recent' ? this.scroller.scrollWidth : 0;
  }

  private draw(): void {
    clear(this.grid);
    this.grid.append(...['Mon', '', 'Wed', '', 'Fri', '', ''].map((text, i) => {
      const node = el('span', { class: 'cal-weekday', text });
      node.style.gridArea = `${i + 2} / 1`;
      return node;
    }));
    calendarWeeks(this.rides, this.range, this.now).forEach((week, column) => {
      // A month is named over the week its 1st falls in.
      const first = week.find((d) => d?.day.endsWith('-01'));
      if (first) {
        const month = el('span', { class: 'cal-month', text: dateOf(first.day).toLocaleDateString(undefined, { month: 'short' }) });
        month.style.gridArea = `1 / ${column + 2}`;
        this.grid.append(month);
      }
      week.forEach((d, row) => {
        if (!d) return;
        const node = d.rides === 0
          ? el('span', { class: 'cal-day', title: label(d), dataset: { shade: '0', day: d.day } })
          : el('button', {
            type: 'button', class: 'cal-day', title: label(d), dataset: { shade: String(d.shade), day: d.day },
            attrs: { 'aria-label': label(d), 'aria-pressed': String(d.day === this.selected) },
            on: { click: () => {
              this.select(this.selected === d.day ? undefined : d.day);
              this.onSelect(this.selected);
            } },
          });
        node.style.gridArea = `${row + 2} / ${column + 2}`;
        this.grid.append(node);
      });
    });
  }
}
