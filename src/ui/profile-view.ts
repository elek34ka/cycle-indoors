import { hhmmss } from '../core/format';
import { settings, WEEKLY_GOAL_MINUTES } from '../core/settings';
import type { LibrarySource } from '../library/source';
import { dayOf, dayText, type Day } from '../profile/days';
import { goalProgress, totals, weekStreak, type Totals } from '../profile/history';
import { clear, el, setText, toast } from './dom';
import { MyRides } from './my-rides';
import { loadPanel, recordsPanel } from './progress-panels';
import { RideCalendar } from './ride-calendar';
import { buildRiderData } from './rider-data';

/** 5400 s → "1.5", rounded down so it never reads as the goal before it is */
const hours = (seconds: number) => String(Math.floor(seconds / 360) / 10);

/** The Profile tab: what the rider has done, and their own numbers. */
export class ProfileView {
  private readonly status = el('p', { class: 'empty profile-status' });
  private readonly calendar: RideCalendar;
  private readonly totals = el('table', { class: 'totals' });
  private readonly streak = el('strong', { class: 'streak' });
  private readonly goalText = el('span', { class: 'goal-text' });
  private readonly goalBar = el('div', { class: 'goal-bar' }, [el('div')]);
  private readonly goalInput = el('input', {
    type: 'number', min: String(WEEKLY_GOAL_MINUTES.min / 60), max: String(WEEKLY_GOAL_MINUTES.max / 60), step: '0.5',
    placeholder: 'none', attrs: { 'aria-label': 'Weekly goal, hours' },
  });
  private readonly load = el('div', { class: 'profile-part' });
  private readonly records = el('div', { class: 'profile-part' });
  private readonly rides: MyRides;
  private day: Day | undefined;

  constructor(root: HTMLElement, private readonly source: LibrarySource) {
    const panel = (id: string) => {
      const node = el('section', { class: 'panel settings-panel profile-panel', id });
      root.append(node);
      return node;
    };
    const history = panel('profile-history');
    history.append(el('h2', { text: 'Ride history' }), this.status);
    this.calendar = new RideCalendar(history, (day) => this.showDay(day));
    this.goalInput.addEventListener('change', () => this.saveGoal());
    history.append(
      el('div', { class: 'totals-scroll' }, [this.totals]),
      el('div', { class: 'streak-line' }, [
        el('span', {}, ['Weeks in a row with a ride: ', this.streak]),
        el('label', { class: 'goal-field' }, ['Weekly goal ', this.goalInput, ' hours']),
        this.goalText,
      ]),
      this.goalBar,
    );
    this.rides = new MyRides(panel('profile-rides'), source, () => { this.calendar.select(undefined); this.showDay(undefined); });
    const load = panel('profile-load');
    const records = panel('profile-records');
    load.append(el('h2', { text: 'Fitness and form' }), this.load);
    records.append(el('h2', { text: 'Personal records' }), this.records);
    buildRiderData(panel('profile-rider'));

    source.on('mine', () => this.update());
    settings.on('change', () => this.showGoal());
    this.update();
  }

  /** Called whenever the tab is shown. */
  open(): void {
    // Ride same session finds catalog entries, so the catalog is needed here too.
    this.source.open();
    this.update(); // it may be another day by now
    this.calendar.showLatest();
  }

  private update(): void {
    const { rides, mineAvailable } = this.source;
    const now = Date.now();
    this.status.hidden = rides.length > 0;
    setText(this.status, mineAvailable === false
      ? 'The ride log is unavailable — this browser is not letting the app store it.'
      : 'No rides yet. Your first ride of a minute or more fills its square here.');
    this.calendar.update(rides, now);
    // The marked day's last ride may just have been removed.
    if (this.day && !rides.some((r) => dayOf(r.startedAt) === this.day)) {
      this.calendar.select(undefined);
      this.showDay(undefined);
    }
    this.showTotals(totals(rides, now));
    const weeks = weekStreak(rides, now);
    setText(this.streak, `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`);
    this.showGoal();
    this.load.replaceChildren(...loadPanel(rides, now));
    this.records.replaceChildren(...recordsPanel(rides, (startedAt) => {
      this.calendar.select(undefined);
      this.day = undefined;
      this.rides.open(startedAt);
    }));
  }

  private showDay(day: Day | undefined): void {
    this.day = day;
    this.rides.setFilter(day ? { label: dayText(day), matches: (r) => dayOf(r.startedAt) === day } : undefined);
  }

  private showTotals(sums: ReturnType<typeof totals>): void {
    clear(this.totals);
    const row = (label: string, t: Totals) => el('tr', {}, [
      el('th', { text: label, attrs: { scope: 'row' } }),
      ...[String(t.rides), hhmmss(t.duration), `${(t.distance / 1000).toFixed(1)} km`, `${Math.round(t.ascent)} m`, String(Math.round(t.tss))]
        .map((text) => el('td', { text })),
    ]);
    this.totals.append(
      el('thead', {}, [el('tr', {}, ['', 'Rides', 'Time', 'Distance', 'Ascent', 'TSS'].map((text) => el('th', { text })))]),
      el('tbody', {}, [row('This week', sums.week), row('This month', sums.month), row('This year', sums.year)]),
    );
  }

  private showGoal(): void {
    const goal = settings.current.weeklyGoalMinutes;
    if (document.activeElement !== this.goalInput || goal === null) this.goalInput.value = goal === null ? '' : String(goal / 60);
    this.goalText.hidden = this.goalBar.hidden = goal === null;
    if (goal === null) return;
    const ridden = totals(this.source.rides, Date.now()).week.duration;
    const { percent, reached } = goalProgress(ridden, goal);
    setText(this.goalText, `${hours(ridden)} h of ${goal / 60} h, ${percent} %${reached ? ' — goal reached' : ''}`);
    (this.goalBar.firstElementChild as HTMLElement).style.width = `${Math.min(100, percent)}%`;
  }

  private saveGoal(): void {
    const text = this.goalInput.value.trim();
    const minutes = Math.round(Number(text) * 60);
    if (text !== '' && !(minutes >= WEEKLY_GOAL_MINUTES.min && minutes <= WEEKLY_GOAL_MINUTES.max)) {
      const { weeklyGoalMinutes: goal } = settings.current;
      this.goalInput.value = goal === null ? '' : String(goal / 60);
      toast(`Weekly goal must be between ${WEEKLY_GOAL_MINUTES.min / 60} and ${WEEKLY_GOAL_MINUTES.max / 60} hours, or empty for none`, 'error');
      return;
    }
    settings.patch({ weeklyGoalMinutes: text === '' ? null : minutes });
  }
}
