import { hhmmss, mmss } from '../core/format';
import { settings } from '../core/settings';
import { zoneForRatio } from '../core/zones';
import { displayName } from '../catalog/names';
import type { CompactBlock, PlanEntry } from '../catalog/types';
import {
  SOURCE_LABELS, catalogPlans, catalogWorkouts,
  type EntrySource, type RouteItem, type WorkoutItem,
} from '../library/entries';
import {
  NO_FILTERS, filterRoutes, filterWorkouts, isFiltered, passesDone, tagsOf,
  type DoneFilter, type LibraryFilters, type LibrarySection,
} from '../library/filter';
import { planProgress } from '../library/plans';
import type { LibrarySource } from '../library/source';
import { session } from '../session/session';
import { targetText } from '../workout/targets';
import type { Segment } from '../workout/types';
import { confirmDialog } from './confirm';
import { clear, el, toast } from './dom';
import { routeMeta, routeProfileSvg, workoutMeta, workoutProfileSvg } from './library-profile';
import { loadFile as parseFile } from '../loaders';
import type { RendererLoader } from '../scene/render/types';
import { RouteSmootherView } from './route-smoother-view';

const SECTIONS: { key: LibrarySection; label: string }[] = [
  { key: 'workouts', label: 'Workouts' },
  { key: 'routes', label: 'Routes' },
  { key: 'plans', label: 'Plans' },
];

/** The sources each section can list. */
const SECTION_SOURCES: Record<LibrarySection, EntrySource[]> = {
  workouts: ['builtin', 'catalog', 'mine'],
  routes: ['catalog', 'mine'],
  plans: ['catalog'],
};


const planMeta = (p: PlanEntry) =>
  `${p.totals.workouts} workouts · ${Math.round(p.totals.duration / 360) / 10} h · TSS ${Math.round(p.totals.tss)}`;
/** A compact block's target as the ride screen writes it: "180–240 W (60–80%)". */
function blockTarget(block: CompactBlock, ftp: number): string {
  if (block[1] === null) return 'Free ride';
  return targetText({ powerStart: block[1], powerEnd: block[2] ?? block[1] } as Segment, ftp) ?? '';
}

/** A workout's blocks, one zone-coloured line each, in watts at `ftp`.
 *  Workouts' detail and a plan's preview both show blocks through this. */
function blockList(blocks: CompactBlock[], ftp: number): HTMLElement {
  const list = el('ol', { class: 'lib-blocks' });
  for (const b of blocks) {
    const color = b[1] === null ? 'var(--text-faint)' : zoneForRatio(((b[1] ?? 0) + (b[2] ?? b[1] ?? 0)) / 2).color;
    list.append(el('li', {}, [
      el('span', { class: 'bar', attrs: { style: `background:${color}` } }),
      el('span', { text: mmss(b[0]) }),
      el('span', { text: blockTarget(b, ftp) }),
    ]));
  }
  return list;
}

/**
 * The Library tab: workouts, routes and plans from every source, searchable
 * and filterable, each loadable onto the ride with one press. The catalog is
 * fetched when the tab opens, never at boot; without it the built-in workouts
 * are still here.
 */
export class LibraryView {
  private selected: Partial<Record<LibrarySection, string>> = {};
  /** the plan workout opened in place, and the plan it was opened in; kept
   *  here because every re-render rebuilds the detail pane */
  private openPlanWorkout: { plan: string; key: string } | undefined;
  private sectionButtons = new Map<LibrarySection, HTMLButtonElement>();
  private statusNode: HTMLElement;
  private mineNode: HTMLElement;
  private noticeNode: HTMLElement;
  private upNextNode: HTMLElement;
  private filtersNode: HTMLElement;
  private listNode: HTMLElement;
  private detailNode: HTMLElement;
  private tagSelect: HTMLSelectElement | undefined;
  /** the route smoother, built on the first Smooth and then moved between
   *  details, so a re-render keeps its charts, hover and map view */
  private smoother: { host: HTMLElement; view: RouteSmootherView } | undefined;
  /** the route it is open on; nothing else shows it */
  private smoothKey: string | undefined;
  private smoothLoadingKey: string | undefined;
  /** the route whose 3D view is being fetched */
  private sceneLoadingKey: string | undefined;
  /** the 3D view this Library opened, closed when the setting is turned off */
  private sceneView: { close(): void } | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly source: LibrarySource,
    private readonly showRide: () => void,
    /** the 3D view's renderer; tests pass a stand-in, since jsdom has no WebGL */
    private readonly sceneRenderer?: RendererLoader,
  ) {
    clear(root);
    const toggle = el('div', { class: 'toggle lib-sections' });
    for (const { key, label } of SECTIONS) {
      const button = el('button', { type: 'button', text: label, dataset: { section: key }, on: { click: () => this.setSection(key) } });
      this.sectionButtons.set(key, button);
      toggle.append(button);
    }
    this.statusNode = el('div', { class: 'lib-status' });
    this.mineNode = el('div', { class: 'lib-status error lib-mine-status', attrs: { hidden: '' } });
    this.noticeNode = el('div', { class: 'lib-notice', attrs: { role: 'status' } });
    this.upNextNode = el('div', { class: 'up-next lib-up-next', attrs: { hidden: '' } });
    this.filtersNode = el('div', { class: 'lib-filters' });
    this.listNode = el('ul', { class: 'lib-list' });
    this.detailNode = el('div', { class: 'lib-detail' });
    root.append(
      el('div', { class: 'lib-head' }, [toggle, this.statusNode, this.mineNode]),
      this.noticeNode,
      this.upNextNode,
      this.filtersNode,
      el('div', { class: 'lib-body' }, [this.listNode, this.detailNode]),
    );

    session.on('state', () => this.renderRideState());
    settings.on('change', () => {
      if (!settings.current.showRouteScene) { this.sceneView?.close(); this.sceneView = undefined; }
      this.renderContent();
    });
    source.on('catalog', () => {
      this.renderStatus();
      if (this.catalog.status !== 'done') { this.renderUpNext(); return; }
      this.refreshTagOptions();
      this.renderContent();
    });
    source.on('mine', () => this.showMine());
    source.on('loading', () => this.renderRideState());
    this.renderFilters();
    this.renderStatus();
    this.renderContent();
  }

  private get section(): LibrarySection { return settings.current.librarySection; }
  private get filters(): LibraryFilters { return settings.current.libraryFilters; }
  private get personal() { return this.source.personal; }
  private get catalog() { return this.source.catalog; }
  private get index() { return this.source.index; }
  private get mine() { return this.source.mine; }
  private get absent() { return this.source.absent; }
  private get mineAvailable() { return this.source.mineAvailable; }
  private get done() { return this.source.done; }
  private get followedPlan() { return this.source.followedPlan; }
  private get loadingKey() { return this.source.loadingKey; }
  /** Called whenever the tab is shown: fetches a fresh copy of the catalog. */
  open(section?: LibrarySection): void {
    if (section) this.setSection(section);
    this.source.open();
  }

  setSection(section: LibrarySection): void {
    if (section !== this.section) settings.patch({ librarySection: section });
    this.renderFilters();
    this.renderContent();
  }

  private showMine(): void {
    this.mineNode.hidden = this.mineAvailable !== false;
    this.mineNode.textContent = this.mineAvailable ? ''
      : 'My library is unavailable — this browser is not letting the app store files. Files you load still work, but are not kept.';
    this.refreshTagOptions();
    this.renderContent();
  }

  // ---- entries -------------------------------------------------------------

  private workouts(): WorkoutItem[] { return this.source.workouts(); }
  private routes(): RouteItem[] { return this.source.routes(); }
  private plans(): PlanEntry[] { return catalogPlans(this.index); }

  private isDone = (key: string) => this.done.has(key);

  /** Marks are saved in the browser; without storage they cannot be. */
  private get canMark(): boolean { return this.personal !== undefined && this.mineAvailable === true; }

  private rideLocked(): boolean { return this.source.rideLocked(); }

  // ---- rendering -----------------------------------------------------------

  private renderStatus(): void {
    clear(this.statusNode);
    this.statusNode.classList.remove('error');
    const c = this.catalog;
    if (c.status !== 'done') {
      this.statusNode.append(el('span', { text: 'Loading the catalog…' }));
      return;
    }
    if (c.result.ok) {
      const built = new Date(c.result.index.builtAt);
      this.statusNode.append(el('span', {
        text: `Catalog updated ${Number.isNaN(built.getTime()) ? '—' : built.toLocaleDateString()}`,
      }));
      return;
    }
    if (c.result.reason === 'unconfigured') {
      this.statusNode.append(el('span', { text: 'No catalog is set up — built-in workouts only.' }));
      return;
    }
    this.statusNode.classList.add('error');
    this.statusNode.append(
      el('span', { class: 'lib-status-message', text: `${c.result.message}. Built-in workouts are still here.` }),
      el('button', { type: 'button', class: 'btn btn-small', text: 'Retry', on: { click: () => void this.source.refreshCatalog() } }),
    );
  }

  private renderFilters(): void {
    clear(this.filtersNode);
    this.tagSelect = undefined;
    for (const [key, button] of this.sectionButtons) button.classList.toggle('on', key === this.section);
    const f = this.filters;
    const patch = (partial: Partial<LibraryFilters>) => settings.patch({ libraryFilters: { ...this.filters, ...partial } });

    const search = el('input', {
      type: 'text', class: 'lib-search', value: f.search,
      placeholder: this.section === 'routes' ? 'Search name or tag' : 'Search title, author or tag',
      attrs: { 'aria-label': 'Search', 'data-filter': 'search' },
    }) as HTMLInputElement;
    search.addEventListener('input', () => patch({ search: search.value }));
    this.filtersNode.append(el('div', { class: 'field lib-search-field' }, [el('label', { text: 'Search' }), search]));
    const doneSelect = el('select', { class: 'select', attrs: { 'data-filter': 'done', 'aria-label': 'Done' } }) as HTMLSelectElement;
    for (const [value, text] of [['any', 'Done or not'], ['done', 'Done'], ['todo', 'Not done']]) {
      doneSelect.append(el('option', { value, text }));
    }
    doneSelect.value = f.done;
    doneSelect.addEventListener('change', () => patch({ done: doneSelect.value as DoneFilter }));
    const doneField = el('div', { class: 'field' }, [el('label', { text: 'Done' }), doneSelect]);
    if (this.section === 'plans') { this.filtersNode.append(doneField); return; }

    const source = el('select', { class: 'select', attrs: { 'data-filter': 'source', 'aria-label': 'Source' } }) as HTMLSelectElement;
    source.append(el('option', { value: 'all', text: 'All sources' }));
    for (const s of SECTION_SOURCES[this.section]) source.append(el('option', { value: s, text: SOURCE_LABELS[s] }));
    source.value = SECTION_SOURCES[this.section].includes(f.source as EntrySource) ? f.source : 'all';
    source.addEventListener('change', () => patch({ source: source.value as LibraryFilters['source'] }));
    this.filtersNode.append(el('div', { class: 'field' }, [el('label', { text: 'Source' }), source]));

    this.tagSelect = el('select', { class: 'select', attrs: { 'data-filter': 'tag', 'aria-label': 'Tag' } }) as HTMLSelectElement;
    this.tagSelect.addEventListener('change', () => patch({ tag: this.tagSelect!.value }));
    this.filtersNode.append(el('div', { class: 'field' }, [el('label', { text: 'Tag' }), this.tagSelect]));
    this.refreshTagOptions();

    const range = (label: string, minKey: keyof LibraryFilters, maxKey: keyof LibraryFilters) => {
      const input = (key: keyof LibraryFilters, placeholder: string) => {
        const value = f[key] as number | null;
        const node = el('input', {
          type: 'number', min: '0', placeholder, value: value === null ? '' : String(value),
          attrs: { 'data-filter': key, 'aria-label': `${label} ${placeholder}` },
        }) as HTMLInputElement;
        node.addEventListener('input', () => {
          const n = node.value.trim() === '' ? null : Number(node.value);
          patch({ [key]: n === null || Number.isNaN(n) ? null : n });
        });
        return node;
      };
      this.filtersNode.append(el('div', { class: 'field' }, [
        el('label', { text: label }),
        el('div', { class: 'lib-range' }, [input(minKey, 'min'), el('span', { text: '–' }), input(maxKey, 'max')]),
      ]));
    };
    if (this.section === 'workouts') {
      range('Minutes', 'minMinutes', 'maxMinutes');
      this.filtersNode.append(doneField);
    } else {
      range('Distance km', 'minKm', 'maxKm');
      range('Ascent m', 'minAscent', 'maxAscent');
    }
  }

  /** Tag choices follow the entries in hand; a remembered tag stays selectable
   *  until the catalog that has it arrives. */
  private refreshTagOptions(): void {
    const select = this.tagSelect;
    if (!select) return;
    const tags = tagsOf(this.section === 'workouts' ? this.workouts() : this.routes());
    const current = this.filters.tag;
    if (current && !tags.includes(current)) tags.unshift(current);
    clear(select);
    select.append(el('option', { value: '', text: 'Any tag' }));
    for (const tag of tags) select.append(el('option', { value: tag, text: tag }));
    select.value = current;
  }

  private renderContent(): void {
    this.renderList();
    this.renderDetail();
    this.renderUpNext();
    this.renderRideState();
  }

  private renderList(): void {
    clear(this.listNode);
    const f = this.filters;
    if (this.section === 'workouts') {
      const all = this.workouts();
      const shown = filterWorkouts(all, f, this.isDone);
      for (const w of shown) this.listNode.append(this.workoutRow(w));
      if (shown.length === 0) this.listNode.append(this.emptyRow(all.length, 'workouts'));
    } else if (this.section === 'routes') {
      const all = this.routes();
      const shown = filterRoutes(all, f);
      for (const r of shown) this.listNode.append(this.routeRow(r));
      if (shown.length === 0) this.listNode.append(this.emptyRow(all.length, 'routes'));
    } else {
      const all = this.plans();
      const words = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const titles = new Map(catalogWorkouts(this.index).map((w) => [w.id, w.title]));
      // A plan matches on its own title or any of its workouts' titles.
      const text = (p: PlanEntry) => [p.title, ...p.workouts.map((id) => titles.get(id) ?? '')].join('\n').toLowerCase();
      const shown = all.filter((p) => words.every((word) => text(p).includes(word)));
      // The plan being followed comes first; the rest keep the catalog's order.
      shown.sort((a, b) => Number(b.id === this.followedPlan) - Number(a.id === this.followedPlan));
      for (const p of shown) this.listNode.append(this.planRow(p));
      if (shown.length === 0) this.listNode.append(this.emptyRow(all.length, 'plans'));
    }
  }

  private emptyRow(total: number, noun: string): HTMLElement {
    if (total > 0 && isFiltered(this.filters, this.section)) {
      return el('li', { class: 'empty lib-empty' }, [
        el('div', { text: `No ${noun} match these filters.` }),
        el('button', {
          type: 'button', class: 'btn btn-small', text: 'Clear filters',
          on: { click: () => { settings.patch({ libraryFilters: NO_FILTERS }); this.renderFilters(); } },
        }),
      ]);
    }
    const why = this.catalog.status === 'done' && !this.catalog.result.ok ? ' The catalog is not available.' : '';
    return el('li', { class: 'empty lib-empty', text: `No ${noun} yet.${why}` });
  }

  private tags(source: EntrySource, tags: string[], doneKey?: string, absent = false): HTMLElement {
    return el('div', { class: 'lib-tags' }, [
      doneKey ? this.doneBadge(doneKey) : null,
      el('span', { class: 'lib-source', text: SOURCE_LABELS[source] }),
      absent ? el('span', { class: 'lib-absent-tag', text: 'Not on this device' }) : null,
      ...tags.map((t) => el('span', { class: 'lib-tag', text: t })),
    ]);
  }

  /** "Done 12 Oct" on a done workout, nothing otherwise. */
  private doneBadge(key: string): HTMLElement | null {
    const at = this.done.get(key);
    if (at === undefined) return null;
    const day = new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return el('span', { class: 'lib-done', text: `Done ${day}`, title: `Marked done on ${new Date(at).toLocaleDateString()}` });
  }

  /** Mark as done / not done, disabled with the reason when it cannot save. */
  private doneToggle(key: string, small = false): HTMLButtonElement {
    const done = this.done.has(key);
    const button = el('button', {
      type: 'button', class: `btn lib-done-toggle${small ? ' btn-small' : ''}`, dataset: { key },
      text: small ? (done ? 'Undo done' : 'Done') : done ? 'Mark as not done' : 'Mark as done',
      on: { click: (e) => { e.stopPropagation(); void this.toggleDone(key); } },
    }) as HTMLButtonElement;
    if (!this.canMark) {
      button.disabled = true;
      button.title = 'Done marks cannot be saved in this browser';
    }
    return button;
  }

  private async toggleDone(key: string): Promise<void> {
    if (!this.canMark) return;
    try {
      await this.personal!.setDone(key, !this.done.has(key));
    } catch (err) {
      toast(`Could not save the done mark: ${(err as Error).message}`, 'error');
    }
  }

  private row(
    key: string, profile: Element, title: string, meta: string, tags: HTMLElement, ride?: () => void, absent = false,
  ): HTMLElement {
    const li = el('li', {
      class: `lib-item${this.selected[this.section] === key ? ' selected' : ''}${absent ? ' lib-absent' : ''}`,
      dataset: { key },
      on: { click: () => { this.selected[this.section] = key; this.renderContent(); } },
    }, [
      profile,
      el('div', { class: 'lib-item-main' }, [
        el('div', { class: 'lib-title', text: title, title }),
        el('div', { class: 'lib-meta', text: meta }),
        tags,
      ]),
    ]);
    if (ride) li.append(this.rideButton(key, ride));
    return li;
  }

  private rideButton(key: string, ride: () => void, large = false): HTMLButtonElement {
    return el('button', {
      type: 'button', class: `btn btn-primary lib-ride${large ? '' : ' btn-small'}`, text: 'Ride', dataset: { key },
      on: { click: (e) => { e.stopPropagation(); ride(); } },
    });
  }

  private workoutRow(w: WorkoutItem): HTMLElement {
    return this.row(w.key, workoutProfileSvg(w.blocks), w.title, workoutMeta(w), this.tags(w.source, w.tags, w.key, w.absent),
      w.absent ? undefined : () => void this.source.ride(w, w.title), w.absent);
  }

  private routeRow(r: RouteItem): HTMLElement {
    return this.row(r.key, routeProfileSvg(r.profile), r.name, routeMeta(r), this.tags(r.source, r.tags, undefined, r.absent),
      r.absent ? undefined : () => void this.source.ride(r, r.name), r.absent);
  }

  private planRow(p: PlanEntry): HTMLElement {
    const t = p.totals;
    const profile = el('div', { class: 'lib-plan-weeks' }, [
      el('strong', { text: String(t.workouts) }), el('span', { text: t.workouts === 1 ? 'workout' : 'workouts' }),
    ]);
    const progress = planProgress(p, (id) => this.isDone(`catalog:${id}`));
    const following = this.followedPlan === p.id ? ' · following' : '';
    return this.row(`catalog:${p.id}`, profile, p.title, `${planMeta(p)} · ${progress.done} of ${progress.total} done${following}`,
      this.tags('catalog', []));
  }

  private renderDetail(): void {
    clear(this.detailNode);
    const key = this.selected[this.section];
    if (this.section !== 'routes') this.closeSmoother();
    if (this.section === 'workouts') {
      const w = this.workouts().find((x) => x.key === key);
      if (w) { this.workoutDetail(w); return; }
    } else if (this.section === 'routes') {
      const r = this.routes().find((x) => x.key === key);
      if (r && r.key === this.smoothKey) { this.routeDetail(r); return; }
      // Another route, or this one is gone: the smoother is closed.
      this.closeSmoother();
      if (r) { this.routeDetail(r); return; }
    } else {
      const p = this.plans().find((x) => `catalog:${x.id}` === key);
      if (p) { this.planDetail(p); return; }
    }
    const noun = this.section === 'workouts' ? 'a workout' : this.section === 'routes' ? 'a route' : 'a plan';
    this.detailNode.append(el('div', { class: 'empty', text: `Select ${noun} to see it here.` }));
  }

  /** The detail pane's contents; optional parts come through as null. */
  private fillDetail(...nodes: (Node | null)[]): void {
    for (const node of nodes) if (node) this.detailNode.append(node);
  }

  private workoutDetail(w: WorkoutItem): void {
    const ftp = settings.current.ftp;
    this.fillDetail(
      el('h2', { text: w.title }),
      el('div', { class: 'lib-meta', text: workoutMeta(w) }),
      w.author ? el('div', { class: 'lib-author', text: `by ${w.author}` }) : null,
      this.tags(w.source, w.tags, w.key, w.absent),
      workoutProfileSvg(w.blocks, 600, 96, 'lib-profile-large'),
      this.actions(w, w.title),
      // textContent, never innerHTML: descriptions come from other people's files
      w.description ? el('p', { class: 'lib-desc', text: w.description }) : null,
      el('div', { class: 'panel-head', text: `Blocks at ${ftp} W FTP` }),
      blockList(w.blocks, ftp),
    );
  }

  /** Ride, and for My library entries, Remove. An entry whose file is not on
   *  this device can only be marked or removed. */
  private actions(item: WorkoutItem | RouteItem, title: string): HTMLElement {
    const row = el('div', { class: 'lib-actions' }, item.absent ? [] : [this.rideButton(item.key, () => void this.source.ride(item, title), true)]);
    // Routes are not workouts: only workouts are marked done.
    if ('title' in item) row.append(this.doneToggle(item.key));
    else if (!item.absent) {
      row.append(this.smoothButton(item));
      if (settings.current.showRouteScene) row.append(this.sceneButton(item));
    }
    if ('title' in item && !this.canMark) {
      row.append(el('span', { class: 'lib-done-note', text: 'Done marks cannot be saved in this browser.' }));
    }
    if (item.source === 'mine') {
      row.append(el('button', {
        type: 'button', class: 'btn btn-danger lib-remove', text: 'Remove from My library',
        on: { click: () => void this.remove(item, title) },
      }));
    }
    if (item.absent) {
      row.append(el('span', {
        class: 'lib-absent-note',
        text: `This file came with a restored backup and is not on this device. Load ${item.fileName ?? 'it'} again to ride it.`,
      }));
    }
    return row;
  }

  private routeDetail(r: RouteItem): void {
    this.fillDetail(
      el('h2', { text: r.name }),
      el('div', { class: 'lib-meta', text: `${routeMeta(r)} · starts ${r.start[0].toFixed(4)}, ${r.start[1].toFixed(4)}` }),
      this.tags(r.source, r.tags, undefined, r.absent),
      routeProfileSvg(r.profile, 600, 96, 'lib-profile-large'),
      this.actions(r, r.name),
      r.key === this.smoothKey ? this.smoother?.host ?? null : null,
    );
  }

  /** Smooth while closed, Close smoother while open on this route. Not tied
   *  to the ride: only the smoother's own Ride this route is. */
  private smoothButton(r: RouteItem): HTMLButtonElement {
    const open = r.key === this.smoothKey;
    const loading = r.key === this.smoothLoadingKey;
    return el('button', {
      type: 'button', class: 'btn lib-smooth', dataset: { key: r.key },
      text: loading ? 'Loading…' : open ? 'Close smoother' : 'Smooth',
      disabled: this.smoothLoadingKey !== undefined,
      on: { click: () => void this.smooth(r) },
    }) as HTMLButtonElement;
  }

  /** Opens the Route 3D preview. Not tied to the ride, so it works mid-ride. */
  private sceneButton(r: RouteItem): HTMLButtonElement {
    const loading = r.key === this.sceneLoadingKey;
    return el('button', {
      type: 'button', class: 'btn lib-scene', dataset: { key: r.key },
      text: loading ? 'Loading…' : '3D view',
      disabled: this.sceneLoadingKey !== undefined,
      on: { click: () => void this.openScene(r) },
    }) as HTMLButtonElement;
  }

  /** The plan's workouts in order, under a heading wherever the sub-folder
   *  changes. Each Ride loads the workout itself, the same entry Workouts
   *  lists. */
  private planDetail(p: PlanEntry): void {
    const byId = new Map(catalogWorkouts(this.index).map((w) => [w.id, w]));
    // Under its sub-folder heading a workout needs no `Week 1 ·` in front.
    const plainTitle = new Map((this.index?.workouts ?? []).map((w) => [w.id, w.title]));
    const groups = el('div', { class: 'lib-plan' });
    let list: HTMLElement | undefined;
    let group: string | undefined;
    const f = this.filters;
    // Open only in the plan it was opened in, and only while still listed.
    const open = this.openPlanWorkout?.plan === p.id ? this.openPlanWorkout.key : undefined;
    let openDrawn = false;
    for (const id of p.workouts) {
      const w = byId.get(id);
      if (!w || !passesDone(f, this.isDone(w.key))) continue;
      const g = w.group ?? '';
      if (!list || g !== group) {
        group = g;
        if (g) groups.append(el('div', { class: 'panel-head lib-plan-group', text: displayName(g) }));
        list = el('ol', { class: 'lib-plan-workouts' });
        groups.append(list);
      }
      if (w.key === open) openDrawn = true;
      list.append(this.planWorkoutRow(p, w, plainTitle.get(id) ?? w.title, w.key === open));
    }
    if (!openDrawn) this.openPlanWorkout = undefined;
    const progress = planProgress(p, (id) => this.isDone(`catalog:${id}`));
    const following = this.followedPlan === p.id;
    const follow = el('button', {
      type: 'button', class: `btn ${following ? '' : 'btn-primary'} lib-follow`,
      text: following ? 'Stop following' : 'Follow this plan',
      on: { click: () => void this.follow(following ? undefined : p.id) },
    }) as HTMLButtonElement;
    if (!this.canMark) {
      follow.disabled = true;
      follow.title = 'The followed plan cannot be saved in this browser';
    }
    this.fillDetail(
      el('h2', { text: p.title }),
      el('div', { class: 'lib-meta', text: `${planMeta(p)} · ${progress.done} of ${progress.total} done` }),
      el('div', { class: 'lib-actions' }, [follow]),
      groups.childElementCount > 0 ? groups : el('div', { class: 'empty', text: 'No workouts in this plan match the done filter.' }),
    );
  }

  /** One workout of a plan: its line, and its preview under it when open.
   *  The line toggles the preview; Done and Ride stop their own clicks. */
  private planWorkoutRow(p: PlanEntry, w: WorkoutItem, title: string, open: boolean): HTMLElement {
    const previewId = `plan-preview-${w.key.replace(/[^\w-]/g, '_')}`;
    const toggle = el('button', {
      type: 'button', class: 'lib-plan-title', text: title, title: w.title,
      attrs: { 'aria-expanded': String(open), 'aria-controls': previewId },
    });
    const li = el('li', { dataset: { key: w.key }, class: this.isDone(w.key) ? 'done' : '' });
    li.append(el('div', { class: 'lib-plan-row', on: { click: () => this.togglePlanWorkout(p, w, li, toggle, previewId) } }, [
      toggle,
      el('span', { class: 'lib-meta', text: `${hhmmss(w.duration)} · TSS ${Math.round(w.tss)}` }),
      this.doneBadge(w.key) ?? el('span'),
      this.doneToggle(w.key, true),
      this.rideButton(w.key, () => void this.source.ride(w, w.title)),
    ]));
    if (open) li.append(this.planWorkoutPreview(w, previewId));
    return li;
  }

  /** Opens or folds a plan workout in the DOM as it is, without a re-render,
   *  so a long plan's list does not move under the pointer. */
  private togglePlanWorkout(p: PlanEntry, w: WorkoutItem, li: HTMLElement, toggle: HTMLElement, previewId: string): void {
    const opening = !(this.openPlanWorkout?.plan === p.id && this.openPlanWorkout.key === w.key);
    const plan = li.closest('.lib-plan') ?? li;
    for (const preview of Array.from(plan.querySelectorAll('.lib-plan-preview'))) preview.remove();
    for (const t of Array.from(plan.querySelectorAll('.lib-plan-title[aria-expanded="true"]'))) t.setAttribute('aria-expanded', 'false');
    this.openPlanWorkout = opening ? { plan: p.id, key: w.key } : undefined;
    if (!opening) return;
    li.append(this.planWorkoutPreview(w, previewId));
    toggle.setAttribute('aria-expanded', 'true');
  }

  /** What Workouts' detail shows about the ride itself; the row above it
   *  already has the title, Done and Ride. Text only, never HTML. */
  private planWorkoutPreview(w: WorkoutItem, id: string): HTMLElement {
    const ftp = settings.current.ftp;
    return el('div', { id, class: 'lib-plan-preview' }, [
      workoutProfileSvg(w.blocks, 600, 72, 'lib-profile-large'),
      w.author ? el('div', { class: 'lib-author', text: `by ${w.author}` }) : null,
      w.description ? el('p', { class: 'lib-desc', text: w.description }) : null,
      el('div', { class: 'panel-head', text: `Blocks at ${ftp} W FTP` }),
      blockList(w.blocks, ftp),
    ]);
  }

  private async follow(planId: string | undefined): Promise<void> {
    try {
      await this.personal?.follow(planId);
    } catch (err) {
      toast(`Could not save the followed plan: ${(err as Error).message}`, 'error');
    }
  }

  /**
   * Up next for the followed plan, in the Plans section and on the ride
   * screen's Workout panel: its first workout not done, with Ride, or why
   * there is none.
   */
  private renderUpNext(): void {
    const panel = document.getElementById('up-next');
    const targets = [this.upNextNode, ...(panel ? [panel] : [])];
    for (const target of targets) {
      clear(target);
      target.hidden = this.followedPlan === undefined || (target === this.upNextNode && this.section !== 'plans');
    }
    const planId = this.followedPlan;
    if (!planId) return;
    for (const target of targets) target.append(...this.upNextContent(planId));
  }

  private upNextContent(planId: string): Node[] {
    const line = (text: string, cls = '') => [el('span', { class: `up-next-text ${cls}`.trim(), text })];
    if (this.catalog.status !== 'done') return line('Up next: loading the plan…');
    const index = this.index;
    if (!index) return line('Up next is unavailable — the catalog cannot be reached.', 'error');
    const plan = index.plans.find((p) => p.id === planId);
    if (!plan) return line(`The plan you follow, "${displayName(planId.replace(/^plan:/, ''))}", is no longer published.`, 'error');
    const progress = planProgress(plan, (id) => this.isDone(`catalog:${id}`));
    if (progress.complete) return line(`${plan.title} is complete — all ${progress.total} workouts done.`);
    const w = catalogWorkouts(index).find((x) => x.id === progress.next);
    if (!w) return line(`Up next is unavailable in ${plan.title}.`, 'error');
    return [
      el('span', { class: 'up-next-text' }, [
        el('span', { class: 'up-next-label', text: `Up next in ${plan.title} (${progress.done + 1} of ${progress.total})` }),
        el('strong', { class: 'up-next-title', text: w.title }),
        el('span', { class: 'lib-meta', text: `${hhmmss(w.duration)} · TSS ${Math.round(w.tss)}` }),
      ]),
      this.rideButton(w.key, () => void this.source.ride(w, w.title)),
    ];
  }

  /** Ride buttons follow the session: no loading over a ride in progress. */
  private renderRideState(): void {
    const locked = this.rideLocked();
    this.noticeNode.textContent = locked ? 'A ride is in progress. Finish it to load a different workout or route.' : '';
    this.noticeNode.hidden = !locked;
    const panel = document.getElementById('up-next');
    const buttons = [
      ...Array.from(this.root.querySelectorAll<HTMLButtonElement>('.lib-ride')),
      ...Array.from(panel?.querySelectorAll<HTMLButtonElement>('.lib-ride') ?? []),
    ];
    for (const button of buttons) {
      const loading = button.dataset.key === this.loadingKey;
      button.disabled = locked || this.loadingKey !== undefined;
      button.textContent = loading ? 'Loading…' : 'Ride';
      button.title = locked ? 'A ride is in progress' : '';
    }
  }

  // ---- loading -------------------------------------------------------------

  /** Opens the smoother on a route, or closes it if it is open there. */
  private async smooth(r: RouteItem): Promise<void> {
    if (r.key === this.smoothKey) {
      this.closeSmoother();
      this.renderDetail();
      return;
    }
    if (this.smoothLoadingKey !== undefined || !r.fileName) return;
    this.smoothLoadingKey = r.key;
    this.renderDetail();
    try {
      const bytes = await this.source.entryBytes(r);
      // The rider may have moved on while the file was on its way.
      if (this.section !== 'routes' || this.selected.routes !== r.key) return;
      const smoother = this.ensureSmoother();
      // Shown before the route arrives, so the map frames it at its real size.
      this.smoothKey = r.key;
      this.renderDetail();
      if (!await smoother.view.load(new File([bytes as BlobPart], r.fileName))) this.closeSmoother();
    } catch (err) {
      toast(`Could not smooth "${r.name}": ${(err as Error).message}`, 'error');
    } finally {
      this.smoothLoadingKey = undefined;
      this.renderDetail();
    }
  }

  /**
   * Fetches a route as Ride does (checked against the catalog, or kept in My
   * library) and parses it on its own, then opens the 3D view over the
   * Library. The ride is never loaded: the window has its own course. The
   * window's code, and three.js behind it, load only now.
   */
  private async openScene(r: RouteItem): Promise<void> {
    if (this.sceneLoadingKey !== undefined || !r.fileName || !settings.current.showRouteScene) return;
    this.sceneLoadingKey = r.key;
    this.renderDetail();
    try {
      const bytes = await this.source.entryBytes(r);
      const { track } = await parseFile(new File([bytes as BlobPart], r.fileName), { ftp: settings.current.ftp });
      if (!track) throw new Error('it is not a route');
      const { openRouteScene, sceneProblem } = await import('./route-scene-view');
      const problem = sceneProblem(track);
      if (problem) throw new Error(problem);
      // The rider may have moved on while the file was on its way.
      if (this.section !== 'routes' || this.selected.routes !== r.key || !settings.current.showRouteScene) return;
      this.sceneView = openRouteScene({ track, name: r.name, loadRenderer: this.sceneRenderer });
    } catch (err) {
      toast(`Could not load "${r.name}": ${(err as Error).message}`, 'error');
    } finally {
      this.sceneLoadingKey = undefined;
      this.renderDetail();
    }
  }

  private ensureSmoother(): { host: HTMLElement; view: RouteSmootherView } {
    if (!this.smoother) {
      const host = el('div', { class: 'lib-smoother', id: 'lib-smoother' });
      const view = new RouteSmootherView(host, {
        idPrefix: 'lib-smoother',
        filePicker: false,
        heading: 'Smooth this route',
        intro: 'Takes the jitter and the sudden ramps out of the route’s elevation. The settings are the same as '
          + 'in Settings → Route smoother. The route on the ride is not changed until you press Ride this route.',
        onRide: () => this.showRide(),
      });
      this.smoother = { host, view };
    }
    return this.smoother;
  }

  private closeSmoother(): void {
    if (this.smoothKey === undefined) return;
    this.smoothKey = undefined;
    this.smoother?.view.unload();
  }

  /** Forgets a kept file, or an entry not on this device. Whatever is loaded
   *  on the ride stays loaded. */
  private async remove(item: WorkoutItem | RouteItem, title: string): Promise<void> {
    const both = [...this.mine, ...this.absent].find((f) => f.sha256 === item.id);
    const confirmed = await confirmDialog({
      title: 'Remove from My library?',
      message: item.absent
        ? `"${title}" will no longer be listed in My library${both?.workout && both.route ? ', as a workout or as a route' : ''}.`
        : `"${title}" will no longer be kept in this browser`
          + `${both?.workout && both.route ? ', as a workout or as a route' : ''}. `
          + 'The file on your computer is not touched, and a ride that has it loaded keeps it.',
      confirmText: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    try {
      if (item.absent) await this.personal?.removeRef(item.id);
      else await this.personal?.remove(item.id);
      delete this.selected[this.section];
      this.renderContent();
    } catch (err) {
      toast(`Could not remove it: ${(err as Error).message}`, 'error');
    }
  }
}
