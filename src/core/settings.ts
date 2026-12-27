import { Emitter } from './pubsub';
import { PRESETS, matchPreset, type SmoothingParams, type SmoothingPreset } from '../activity/smoothing';
import { NO_FILTERS, type LibraryFilters, type LibrarySection } from '../library/filter';
import { CHAINRING_TEETH, SPROCKET_TEETH, validTeeth } from '../session/gears';
import { cleanHistory, type HistoryEntry } from '../profile/rider-history';
import { DEFAULT_BOUNDS, boundsProblem, type ZoneKind } from './zones';

export interface Settings {
  ftp: number;            // W
  hrMax: number;          // bpm
  riderWeight: number;    // kg
  bikeWeight: number;     // kg
  wheelCircumference: number; // mm, for speed from a wheel-revolution sensor (phase 2)
  useMockDevices: boolean;
  smoothPowerSeconds: number; // display smoothing for power and HR (0 = raw)
  showMiniMap: boolean;
  /** where the rider dragged the route map, in px from the window's top-left;
   *  null keeps it in its default corner of the workout graph */
  miniMapPosition: { left: number; top: number } | null;
  /** keep the mini map centred on the rider rather than showing the whole route */
  miniMapFollow: boolean;
  /** try to reconnect already-paired Bluetooth devices when the app loads */
  autoConnectBle: boolean;
  /** the ride view's left panel (workout and route) */
  showSidebar: boolean;
  /** shows diagnostic tools, such as the Bluetooth log download */
  debugMode: boolean;
  /** offers the Route 3D preview (3D view on Library routes); off hides it */
  showRouteScene: boolean;
  /** the Route smoother's last parameters, and which preset they came from */
  routeSmoothing: SmoothingParams & { preset: SmoothingPreset };
  /** upload each finished ride to Strava without pressing the button */
  stravaAutoUpload: boolean;
  /** the Library's open section and its search and filters */
  librarySection: LibrarySection;
  libraryFilters: LibraryFilters;
  /** the rider's power zones: upper bounds of Z1–Z6 as fractions of FTP; null is the formula */
  powerZoneBounds: number[] | null;
  /** the rider's heart-rate zones: upper bounds of Z1–Z4 as fractions of max HR; null is the formula */
  hrZoneBounds: number[] | null;
  /** ride time the rider aims for each week, from Monday; null is no goal */
  weeklyGoalMinutes: number | null;
  /** FTP and rider weight as they were changed, one entry a day, oldest first */
  ftpHistory: HistoryEntry[];
  weightHistory: HistoryEntry[];
  /** virtual gears while a gradient is held; inactive until both counts below are entered */
  virtualShifting: boolean;
  /** the real gear the chain stays on, in teeth; null until the rider enters it */
  chainringTeeth: number | null;
  sprocketTeeth: number | null;
  /** System follows the OS; the 3D window and saved images stay dark either way */
  theme: ThemeChoice;
}

/** The weekly goal's allowed range. */
export const WEEKLY_GOAL_MINUTES = { min: 30, max: 2400 } as const;

export type ThemeChoice = 'system' | 'light' | 'dark';
const LIBRARY_SECTIONS: readonly LibrarySection[] = ['workouts', 'routes', 'plans'];
const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

const DEFAULTS: Settings = {
  ftp: 220,
  hrMax: 185,
  riderWeight: 75,
  bikeWeight: 8,
  wheelCircumference: 2096,
  useMockDevices: false,
  smoothPowerSeconds: 3,
  showMiniMap: true,
  miniMapPosition: null,
  miniMapFollow: true,
  autoConnectBle: true,
  showSidebar: true,
  debugMode: false,
  showRouteScene: false,
  routeSmoothing: { ...PRESETS.medium, preset: 'medium' },
  stravaAutoUpload: false,
  librarySection: 'workouts',
  libraryFilters: NO_FILTERS,
  powerZoneBounds: null,
  hrZoneBounds: null,
  weeklyGoalMinutes: null,
  ftpHistory: [],
  weightHistory: [],
  virtualShifting: false,
  chainringTeeth: null,
  sprocketTeeth: null,
  theme: 'dark',
};

const KEY = 'cycle-indoors.settings.v1';

/**
 * Settings that describe this device rather than the rider: never backed up,
 * and left alone by a restore. Every other setting is personal and travels
 * with the backup. A test lists every key, so a new setting has to be put on
 * one side or the other on purpose.
 */
export const DEVICE_SETTINGS = [
  'miniMapPosition',
  'useMockDevices',
  'autoConnectBle',
  'debugMode',
  // WebGL and GPU vary by device, so whether to offer 3D does too.
  'showRouteScene',
  'librarySection',
  'libraryFilters',
  // Strava is connected per browser, so whether to upload to it is too.
  'stravaAutoUpload',
  // a garage TV and a laptop in a bright room want different looks
  'theme',
] as const satisfies readonly (keyof Settings)[];

/**
 * The rider's own data, edited on the Profile tab. Settings' Reset to
 * defaults leaves it alone: it is not on the page being reset.
 */
export const RIDER_SETTINGS = [
  'ftp',
  'hrMax',
  'riderWeight',
  'bikeWeight',
  'powerZoneBounds',
  'hrZoneBounds',
  'weeklyGoalMinutes',
  'ftpHistory',
  'weightHistory',
] as const satisfies readonly (keyof Settings)[];

type DeviceKey = (typeof DEVICE_SETTINGS)[number];
export type PersonalSettings = Omit<Settings, DeviceKey>;
export type DeviceSettings = Pick<Settings, DeviceKey>;

const isDevice = (key: string) => (DEVICE_SETTINGS as readonly string[]).includes(key);

/** The settings a backup carries. */
export function personalSettings(value: Settings): PersonalSettings {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !isDevice(key))) as PersonalSettings;
}

/** The settings a restore leaves as they are. */
export function deviceSettings(value: Settings): DeviceSettings {
  return Object.fromEntries(Object.entries(value).filter(([key]) => isDevice(key))) as DeviceSettings;
}

/** A backup's settings over this device's own: personal fields from the
 *  backup (defaults for any it lacks, nothing it adds), device fields from
 *  `current`. */
export function settingsFromBackup(current: Settings, backup: Partial<Settings>): Settings {
  const known = Object.keys(DEFAULTS);
  const personal = Object.fromEntries(Object.entries(backup ?? {}).filter(([key]) => known.includes(key) && !isDevice(key)));
  return restoreSettings({ ...personalSettings(DEFAULTS), ...personal, ...deviceSettings(current) });
}

/** Which history follows each recorded value. */
export const RECORDED = { ftp: 'ftpHistory', riderWeight: 'weightHistory' } as const;

/**
 * What to save on opening the app for a rider whose FTP or weight was set
 * before changes were recorded: that value, from today. Never a default,
 * which nobody chose.
 */
export function seedHistory(value: Readonly<Settings>, today: string): Partial<Settings> {
  const seeds: Partial<Settings> = {};
  for (const key of ['ftp', 'riderWeight'] as const) {
    if (value[RECORDED[key]].length === 0 && value[key] !== DEFAULTS[key]) seeds[RECORDED[key]] = [{ day: today, value: value[key] }];
  }
  return seeds;
}

/** Saved settings over the defaults. The smoother's preset name is worked out
 *  again from its values, because the presets' values have moved since some
 *  settings were saved; the values themselves are kept as they were. */
export function restoreSettings(saved: Partial<Settings>): Settings {
  const value = { ...DEFAULTS, ...saved };
  return {
    ...value,
    routeSmoothing: { ...value.routeSmoothing, preset: matchPreset(value.routeSmoothing) },
    // My rides was a Library section until it moved to Profile
    librarySection: LIBRARY_SECTIONS.includes(value.librarySection) ? value.librarySection : 'workouts',
    // filters added later still get their defaults
    libraryFilters: { ...NO_FILTERS, ...saved.libraryFilters },
    // zones that break the rules (a corrupt save or backup) fall back to the formula
    powerZoneBounds: boundsProblem('power', value.powerZoneBounds) ? null : [...value.powerZoneBounds!],
    hrZoneBounds: boundsProblem('hr', value.hrZoneBounds) ? null : [...value.hrZoneBounds!],
    weeklyGoalMinutes: Number.isInteger(value.weeklyGoalMinutes) && value.weeklyGoalMinutes! >= WEEKLY_GOAL_MINUTES.min
      && value.weeklyGoalMinutes! <= WEEKLY_GOAL_MINUTES.max ? value.weeklyGoalMinutes : null,
    ftpHistory: cleanHistory(value.ftpHistory),
    weightHistory: cleanHistory(value.weightHistory),
    // a wrong gear makes every virtual one wrong, so a bad count is asked for again
    chainringTeeth: validTeeth(value.chainringTeeth, CHAINRING_TEETH) ? value.chainringTeeth : null,
    sprocketTeeth: validTeeth(value.sprocketTeeth, SPROCKET_TEETH) ? value.sprocketTeeth : null,
    theme: THEMES.includes(value.theme) ? value.theme : 'dark',
  };
}

/**
 * The bounds to store for zone upper bounds edited in %: fractions rounded to
 * 0.1 % (so 78.4 is 0.784, not 0.7840000000000001), or null when they are the
 * formula's, so an unedited zone set keeps following the formula.
 */
export function zoneBoundsFromPercent(kind: ZoneKind, percents: readonly number[]): number[] | null {
  const bounds = percents.map((p) => Math.round(p * 10) / 1000);
  const formula = DEFAULT_BOUNDS[kind];
  return bounds.length === formula.length && bounds.every((b, i) => b === formula[i]) ? null : bounds;
}

class SettingsStore extends Emitter<{ change: Settings }> {
  private value: Settings;

  constructor() {
    super();
    this.value = { ...DEFAULTS };
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) this.value = restoreSettings(JSON.parse(raw));
    } catch { /* first run, private mode, or cleared storage */ }
  }

  get current(): Readonly<Settings> { return this.value; }

  patch(partial: Partial<Settings>): void {
    this.value = { ...this.value, ...partial };
    try { localStorage.setItem(KEY, JSON.stringify(this.value)); } catch { /* non-fatal */ }
    this.emit('change', this.value);
  }

  /** The app's settings back to their defaults; the rider's own data stays. */
  reset(): void {
    const rider = Object.fromEntries(RIDER_SETTINGS.map((key) => [key, this.value[key]]));
    this.patch({ ...DEFAULTS, ...rider });
  }
}

export const settings = new SettingsStore();
