import { hhmmss, km, stamp } from '../core/format';
import { activityUrl } from '../activity/strava';
import type { RideLogEntry } from '../library/db';
import type { RouteItem, WorkoutItem } from '../library/entries';
import { rideKey, rideTitle, type LibrarySource } from '../library/source';
import type { Found, Replay } from '../ride-log/replay';
import { session } from '../session/session';
import { confirmDialog } from './confirm';
import { clear, el, toast } from './dom';
import { routeMeta, routeProfileSvg, workoutMeta, workoutProfileSvg } from './library-profile';

/** How many rides are listed at first, and how many more each Show more adds. */
export const RIDES_SHOWN = 10;

const rideMeta = (r: RideLogEntry) =>
  `${hhmmss(r.duration)} · ${km(r.distance)} km · ${Math.round(r.avgPower)} W · TSS ${Math.round(r.tss)}`;

/** Narrows the list, e.g. to the rides of one day. */
export interface RideFilter {
  /** "3 May 2026" */
  label: string;
  matches(ride: RideLogEntry): boolean;
}

/**
 * My rides on the Profile tab: the ride log newest first, and the selected
 * ride's numbers with Ride same session.
 */
export class MyRides {
  private selected: string | undefined;
  private shown = RIDES_SHOWN;
  private filter: RideFilter | undefined;

  private readonly notice = el('div', { class: 'lib-notice', attrs: { role: 'status' } });
  private readonly filterBar = el('div', { class: 'rides-filter' });
  private readonly list = el('ul', { class: 'lib-list' });
  private readonly more: HTMLButtonElement;
  private readonly detail = el('div', { class: 'lib-detail' });

  constructor(
    private readonly host: HTMLElement,
    private readonly source: LibrarySource,
    /** the rider pressed Show all */
    private readonly onShowAll: () => void = () => {},
  ) {
    this.more = el('button', {
      type: 'button', class: 'btn rides-more', text: 'Show more',
      on: { click: () => { this.shown += RIDES_SHOWN; this.render(); } },
    });
    host.append(
      el('h2', { text: 'My rides' }), this.notice, this.filterBar,
      el('div', { class: 'lib-body' }, [el('div', { class: 'rides-column' }, [this.list, this.more]), this.detail]),
    );
    source.on('mine', () => this.render());
    // a ride of a catalog workout can be ridden again once the catalog is here
    source.on('catalog', () => this.renderDetail());
    source.on('loading', () => this.renderRideState());
    session.on('state', () => this.renderRideState());
    this.render();
  }

  setFilter(filter: RideFilter | undefined): void {
    this.filter = filter;
    this.shown = RIDES_SHOWN;
    this.render();
  }

  /** Shows one ride's details, listing as many rides as it takes to reach it. */
  open(startedAt: number): void {
    const at = this.source.rides.findIndex((r) => r.startedAt === startedAt);
    if (at < 0) return;
    this.filter = undefined;
    this.shown = Math.max(this.shown, at + 1);
    this.selected = rideKey(this.source.rides[at]);
    this.render();
    this.host.scrollIntoView?.({ block: 'start' });
  }

  private render(): void {
    const rides = this.filter ? this.source.rides.filter((r) => this.filter!.matches(r)) : this.source.rides;
    clear(this.filterBar);
    this.filterBar.hidden = this.filter === undefined;
    if (this.filter) {
      this.filterBar.append(
        el('span', { text: `Rides on ${this.filter.label}` }),
        el('button', { type: 'button', class: 'btn btn-small rides-all', text: 'Show all', on: { click: () => this.onShowAll() } }),
      );
    }
    clear(this.list);
    for (const r of rides.slice(0, this.shown)) this.list.append(this.row(r));
    if (rides.length === 0) {
      this.list.append(el('li', {
        class: 'empty lib-empty',
        text: this.source.mineAvailable === false
          ? 'The ride log is unavailable — this browser is not letting the app store it.'
          : 'No rides yet. Every ride of a minute or more is logged here when you press Finish.',
      }));
    }
    this.more.hidden = rides.length <= this.shown;
    this.renderDetail();
  }

  /** One ride: its date where Library entries have a profile. */
  private row(r: RideLogEntry): HTMLElement {
    const day = new Date(r.startedAt);
    const key = rideKey(r);
    const title = rideTitle(r);
    return el('li', {
      class: `lib-item${this.selected === key ? ' selected' : ''}`, dataset: { key },
      on: { click: () => { this.selected = key; this.render(); } },
    }, [
      el('div', { class: 'lib-plan-weeks lib-ride-date' }, [
        el('strong', { text: String(day.getDate()) }),
        el('span', { text: day.toLocaleDateString(undefined, { month: 'short' }) }),
      ]),
      el('div', { class: 'lib-item-main' }, [
        el('div', { class: 'lib-title', text: title, title }),
        el('div', { class: 'lib-meta', text: `${stamp(day)} · ${rideMeta(r)}` }),
        el('div', { class: 'lib-tags' }, [
          r.workout && r.route ? el('span', { class: 'lib-tag', text: r.route.name }) : null,
          r.stravaActivityId !== undefined ? el('span', { class: 'lib-tag', text: 'On Strava' }) : null,
        ]),
      ]),
    ]);
  }

  private renderDetail(): void {
    clear(this.detail);
    const r = this.source.rides.find((x) => rideKey(x) === this.selected);
    if (r) this.rideDetail(r, this.source.replay(r));
    else this.detail.append(el('div', { class: 'empty', text: 'Select a ride to see it here.' }));
    this.renderRideState();
  }

  /** A logged ride's numbers and what was ridden. A log of numbers: there is
   *  no ride to reopen, only its Strava activity when it has one. */
  private rideDetail(r: RideLogEntry, replay: Replay): void {
    const line = (label: string, value: string) =>
      el('li', {}, [el('span', { text: label }), el('strong', { text: value })]);
    const nodes: (Node | null)[] = [
      el('h2', { text: rideTitle(r) }),
      el('div', { class: 'lib-meta', text: stamp(new Date(r.startedAt)) }),
      el('ul', { class: 'lib-ride-numbers' }, [
        line('Duration', hhmmss(r.duration)),
        line('Distance', `${km(r.distance)} km`),
        line('Avg power', `${Math.round(r.avgPower)} W`),
        line('Normalised', `${Math.round(r.normalisedPower)} W`),
        line('TSS', String(Math.round(r.tss))),
        r.avgHr !== undefined ? line('Avg HR', `${r.avgHr} bpm`) : null,
        r.ascent > 0 ? line('Climbed', `${Math.round(r.ascent)} m`) : null,
      ].filter((n) => n !== null)),
      el('div', { class: 'lib-actions' }, [
        r.workout || r.route ? this.replayButton(r, replay.ready) : null,
        r.stravaActivityId !== undefined
          ? el('a', {
            class: 'btn lib-ride-strava', text: 'View on Strava',
            attrs: { href: activityUrl(r.stravaActivityId), target: '_blank', rel: 'noopener' },
          })
          : null,
        el('button', {
          type: 'button', class: 'btn btn-danger lib-remove', text: 'Remove from My rides',
          on: { click: () => void this.removeRide(r) },
        }),
      ]),
      r.workout ? this.ridePreview('workout', r.workout.title, replay.workout!) : null,
      r.route ? this.ridePreview('route', r.route.name, replay.route!) : null,
    ];
    this.detail.append(...nodes.filter((n) => n !== null));
  }

  /** A logged ride's workout or route as today's Library has it. */
  private ridePreview(kind: 'workout' | 'route', title: string, found: Found<WorkoutItem> | Found<RouteItem>): HTMLElement {
    const head = el('div', { class: 'panel-head', text: kind === 'workout' ? 'Workout' : 'Route' });
    const box = (...nodes: (Node | null)[]) => el('div', { class: `lib-ride-preview lib-ride-${kind}`, dataset: { status: found.status } },
      [head, ...nodes]);
    if (found.status === 'pending') return box(el('div', { class: 'lib-meta', text: `Looking for “${title}”…` }));
    if (found.status === 'missing') {
      return box(
        el('div', { class: 'lib-ride-missing', text: `No ${kind} found` }),
        el('div', { class: 'lib-meta', text: `“${title}” is no longer in the Library or My library.` }),
      );
    }
    const item = found.item;
    const profile = 'title' in item ? workoutProfileSvg(item.blocks, 600, 72, 'lib-profile-large')
      : routeProfileSvg(item.profile, 600, 72, 'lib-profile-large');
    return box(
      el('div', { class: 'lib-title', text: 'title' in item ? item.title : item.name }),
      el('div', { class: 'lib-meta', text: 'title' in item ? workoutMeta(item) : routeMeta(item) }),
      profile,
      found.status === 'absent'
        ? el('div', { class: 'lib-ride-missing', text: `This ${kind} is not on this device. Load ${item.fileName ?? 'its file'} again to ride it.` })
        : null,
    );
  }

  /** Loads what the ride had, and only that. Disabled unless all of it is here. */
  private replayButton(r: RideLogEntry, ready: boolean): HTMLButtonElement {
    return el('button', {
      type: 'button', class: 'btn btn-primary lib-replay', text: 'Ride same session',
      dataset: { key: rideKey(r), ready: String(ready) },
      disabled: !ready || this.source.rideLocked() || this.source.loadingKey !== undefined,
      on: { click: () => void this.source.rideSameSession(r) },
    }) as HTMLButtonElement;
  }

  /** Ride same session follows the session: no loading over a ride in progress. */
  private renderRideState(): void {
    const locked = this.source.rideLocked();
    this.notice.textContent = locked ? 'A ride is in progress. Finish it to load a different session.' : '';
    this.notice.hidden = !locked;
    const button = this.detail.querySelector<HTMLButtonElement>('.lib-replay');
    if (!button) return;
    const ready = button.dataset.ready === 'true';
    button.disabled = !ready || locked || this.source.loadingKey !== undefined;
    button.textContent = button.dataset.key === this.source.loadingKey ? 'Loading…' : 'Ride same session';
    button.title = !ready ? 'Its workout or route is not in the Library' : locked ? 'A ride is in progress' : '';
  }

  private async removeRide(r: RideLogEntry): Promise<void> {
    const confirmed = await confirmDialog({
      title: 'Remove this ride?',
      message: `"${rideTitle(r)}" on ${stamp(new Date(r.startedAt))} will no longer be listed in My rides. `
        + 'Done marks and the activity on Strava are not touched.',
      confirmText: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await this.source.personal?.removeRide(r.startedAt);
      this.selected = undefined;
      this.renderDetail();
    } catch (err) {
      toast(`Could not remove it: ${(err as Error).message}`, 'error');
    }
  }
}
