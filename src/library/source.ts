import { courseStore } from '../activity/course-store';
import { CatalogClient, type IndexResult } from '../catalog/client';
import { Emitter } from '../core/pubsub';
import { entryHash, replayOf, type Replay } from '../ride-log/replay';
import { session } from '../session/session';
import type { RideLogEntry, StoredFile, StoredRef } from './db';
import {
  builtinWorkouts, catalogRoutes, catalogWorkouts, mineRoutes, mineWorkouts, type RouteItem, type WorkoutItem,
} from './entries';
import type { LoadedEntries } from './loaded';
import type { PersonalLibrary } from './personal';

/** What loading an entry needs from the rest of the app to put it on the ride. */
export interface LibraryHost {
  loadBuiltin(id: string): boolean;
  /** `entry` is the Library entry the file is, so a finished ride can offer
   *  to mark it done and the ride log can name it */
  loadFile(file: File, origin: 'catalog' | 'mine', entry?: LoadedEntries): Promise<boolean>;
  showRide(): void;
}

export type CatalogState = { status: 'idle' | 'loading' } | { status: 'done'; result: IndexResult };

export const rideKey = (r: RideLogEntry) => `ride:${r.startedAt}`;
/** What a logged ride was: its workout, else its route, else a free ride. */
export const rideTitle = (r: RideLogEntry) => r.workout?.title ?? r.route?.name ?? 'Free ride';

/**
 * Everything there is to ride, and the one way to load it: the catalog, My
 * library, done marks and the ride log, shared by the Library and Profile
 * tabs. One instance, so there is one copy of the catalog and never two loads
 * at once. Draws nothing: a view listens and says so itself.
 */
export class LibrarySource extends Emitter<{
  /** the catalog started or finished loading */
  catalog: void;
  /** My library, done marks, the followed plan or the ride log changed */
  mine: void;
  /** an entry's file started or finished loading */
  loading: void;
  /** a load failed, in words for the rider */
  error: string;
}> {
  catalog: CatalogState = { status: 'idle' };
  /** My library's files; `mineAvailable` is unknown until the store opens */
  mine: StoredFile[] = [];
  /** My library entries from a restored backup whose files are not here */
  absent: StoredRef[] = [];
  mineAvailable: boolean | undefined;
  /** done marks by entry key → when (unix ms) */
  done = new Map<string, number>();
  followedPlan: string | undefined;
  /** the ride log, newest first */
  rides: RideLogEntry[] = [];
  /** the entry or logged ride whose files are being fetched, if any */
  loadingKey: string | undefined;

  constructor(
    private readonly host: LibraryHost,
    private readonly client: CatalogClient = new CatalogClient(),
    readonly personal?: PersonalLibrary,
  ) {
    super();
    personal?.on('change', () => void this.refreshMine());
    void this.refreshMine();
  }

  get index() { return this.catalog.status === 'done' && this.catalog.result.ok ? this.catalog.result.index : undefined; }

  /** Called whenever a tab that lists entries is shown: a fresh catalog. */
  open(): void {
    void this.refreshCatalog();
    void this.refreshMine();
  }

  /** `fresh` when a tab opens; not when Up next just needs the plan, so a
   *  copy already fetched is reused. */
  async refreshCatalog(fresh = true): Promise<void> {
    if (this.catalog.status === 'loading') return;
    this.catalog = { status: 'loading' };
    this.emit('catalog', undefined);
    const result = await this.client.loadIndex(fresh);
    this.catalog = { status: 'done', result };
    this.emit('catalog', undefined);
  }

  private async refreshMine(): Promise<void> {
    if (!this.personal) return;
    this.mineAvailable = await this.personal.available();
    this.mine = await this.personal.entries();
    this.absent = await this.personal.refs();
    this.done = await this.personal.doneMarks();
    this.followedPlan = await this.personal.followed();
    this.rides = await this.personal.rides();
    // Up next needs the followed plan from the catalog. Fetched in the
    // background, and only when a plan is followed: boot never waits on it.
    if (this.followedPlan && this.catalog.status === 'idle') void this.refreshCatalog(false);
    this.emit('mine', undefined);
  }

  workouts(): WorkoutItem[] {
    return [...builtinWorkouts(), ...catalogWorkouts(this.index), ...mineWorkouts(this.mine), ...mineWorkouts(this.absent, true)];
  }

  routes(): RouteItem[] {
    return [...catalogRoutes(this.index), ...mineRoutes(this.mine), ...mineRoutes(this.absent, true)];
  }

  /** What Ride same session would load: by key, else by file hash. */
  replay(r: RideLogEntry): Replay {
    return replayOf(r, this.workouts(), this.routes(), this.catalog.status === 'done');
  }

  /** Nothing is loaded over a ride in progress. */
  rideLocked(): boolean {
    const state = session.snapshot.state;
    return state === 'running' || state === 'paused';
  }

  // ---- loading -------------------------------------------------------------

  /** An entry's file: the kept copy from My library, or the catalog's,
   *  checked against the index. Ride and Smooth both read files this way. */
  async entryBytes(item: WorkoutItem | RouteItem): Promise<Uint8Array> {
    if (item.source === 'mine') {
      const kept = await this.personal?.file(item.id);
      if (!kept) throw new Error('it is no longer in My library');
      return kept.bytes;
    }
    if (!item.file) throw new Error('the catalog does not list its file');
    return this.client.fetchFile(item.file);
  }

  private setLoading(key: string | undefined): void {
    this.loadingKey = key;
    this.emit('loading', undefined);
  }

  async ride(item: WorkoutItem | RouteItem, title: string): Promise<void> {
    if (this.rideLocked() || this.loadingKey !== undefined) return;
    if (item.source === 'builtin') {
      if (this.host.loadBuiltin(item.id)) this.host.showRide();
      return;
    }
    if (!item.fileName || (item.source === 'catalog' && !item.file)) return;
    this.setLoading(item.key);
    try {
      const bytes = await this.entryBytes(item);
      // A ride may have started while the file was on its way.
      if (this.rideLocked()) throw new Error('a ride started in the meantime');
      const loaded = await this.host.loadFile(new File([bytes as BlobPart], item.fileName), item.source === 'mine' ? 'mine' : 'catalog',
        loadedEntries(item, title));
      if (loaded && item.source === 'mine') void this.personal?.used(item.id);
      if (loaded) this.host.showRide();
    } catch (err) {
      this.emit('error', `Could not load "${title}": ${(err as Error).message}`);
    } finally {
      this.setLoading(undefined);
    }
  }

  /**
   * Ride same session: the logged ride's workout and route, loaded as the
   * Library's Ride would, and nothing else. A ride that had no workout is
   * free riding again, and one that had no route has none. Every file is
   * fetched before anything changes, so a failure leaves the ride as it was.
   */
  async rideSameSession(r: RideLogEntry): Promise<void> {
    if (this.rideLocked() || this.loadingKey !== undefined) return;
    const replay = this.replay(r);
    if (!replay.ready) return;
    const workout = replay.workout?.status === 'found' ? replay.workout.item : undefined;
    const route = replay.route?.status === 'found' ? replay.route.item : undefined;
    // A My library FIT file that was both is loaded once, as both.
    const routeToo = route !== undefined && route.key === workout?.key;
    this.setLoading(rideKey(r));
    try {
      const fetchFor = async (item: WorkoutItem | RouteItem | undefined) =>
        item && item.source !== 'builtin' && item.fileName ? new File([await this.entryBytes(item) as BlobPart], item.fileName) : undefined;
      const [workoutFile, routeFile] = await Promise.all([fetchFor(workout), routeToo ? undefined : fetchFor(route)]);
      if (this.rideLocked()) throw new Error('a ride started in the meantime');
      const origin = (item: WorkoutItem | RouteItem) => (item.source === 'mine' ? 'mine' : 'catalog');
      if (workout) {
        const loaded = workout.source === 'builtin' ? this.host.loadBuiltin(workout.id)
          : workoutFile !== undefined && await this.host.loadFile(workoutFile, origin(workout), loadedEntries(workout, workout.title, routeToo));
        if (!loaded) return;
      }
      if (route && !routeToo) {
        if (!routeFile || !await this.host.loadFile(routeFile, origin(route), loadedEntries(route, route.name))) return;
      }
      // Same session: what it did not have, it does not get either.
      if (!workout) session.loadWorkout(undefined);
      if (!route) courseStore.unload();
      for (const item of [workout, route]) if (item?.source === 'mine') void this.personal?.used(item.id);
      this.host.showRide();
    } catch (err) {
      this.emit('error', `Could not load "${rideTitle(r)}": ${(err as Error).message}`);
    } finally {
      this.setLoading(undefined);
    }
  }
}

/** What a Library load tells the ride about the file, so the summary can
 *  offer a done mark and the ride log can find it again. A My library FIT
 *  workout can carry its route too, under the one key. */
export function loadedEntries(item: WorkoutItem | RouteItem, title: string, routeToo = item.source === 'mine'): LoadedEntries {
  const sha256 = entryHash(item);
  const entry = { key: item.key, title, ...(sha256 ? { sha256 } : {}) };
  return 'title' in item ? { workout: entry, ...(routeToo ? { route: entry } : {}) } : { route: entry };
}
