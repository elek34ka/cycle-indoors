import { Emitter } from '../core/pubsub';
import { hub as defaultHub, type DeviceHub } from './hub';
import type { Device } from './types';
import {
  addReading, alignSeconds, compareStats, findDelay, liveFigures, toCsv,
  type CompareStats, type LiveFigures, type Row, type Series,
} from './power-compare';

export interface ComparisonResult {
  trainerLabel: string;
  meterLabel: string;
  startedAt: Date;
  /** whole seconds of the test */
  seconds: number;
  /** per second, with the carry-over; what the graph draws */
  rows: Row[];
  /** the trainer's lag behind the meter, s (negative: it leads) */
  delay: number;
  /** undefined when too few seconds were compared */
  stats?: CompareStats;
  csv: string;
}

export interface LiveComparison extends LiveFigures {
  trainerLabel: string;
  meterLabel: string;
  elapsed: number;
}

/**
 * Records a trainer's and a power meter's power side by side. It listens to
 * the two devices directly and never reads `hub.snapshot()`: the snapshot
 * holds one merged power, and a Cadence only meter's power never reaches
 * it. Adding two listeners is all it does, so it cannot change the ride.
 *
 * Readings are binned by when they arrive, not by a timer, so a hidden
 * tab's throttled timers cannot drop or merge seconds.
 */
export class PowerComparison extends Emitter<{ change: void }> {
  private run: {
    trainer: Device;
    meter: Device;
    start: number;
    startedAt: Date;
    trainerSeries: Series;
    meterSeries: Series;
    cleanups: (() => void)[];
  } | undefined;
  private last: ComparisonResult | undefined;

  constructor(
    private readonly hub: DeviceHub = defaultHub,
    private readonly now: () => number = () => performance.now(),
  ) {
    super();
  }

  get running(): boolean { return this.run !== undefined; }

  /** The last finished test, until the next one starts or the page reloads. */
  get result(): ComparisonResult | undefined { return this.last; }

  start(trainer: Device, meter: Device): void {
    if (this.run) this.finish();
    this.last = undefined;
    const start = this.now();
    const trainerSeries: Series = [];
    const meterSeries: Series = [];
    const listen = (device: Device, series: Series) => device.onTelemetry((t) => {
      if (t.power === undefined || !Number.isFinite(t.power)) return;
      const second = Math.floor((this.now() - start) / 1000);
      if (second >= 0) addReading(series, second, t.power);
    });
    this.run = {
      trainer, meter, start, startedAt: new Date(), trainerSeries, meterSeries,
      cleanups: [
        listen(trainer, trainerSeries),
        listen(meter, meterSeries),
        // A dropped link keeps the same Device and resumes into later
        // seconds; a device that is forgotten ends the test.
        this.hub.on('devices', (list) => {
          if (!list.includes(trainer) || !list.includes(meter)) this.stop();
        }),
      ],
    };
    this.emit('change', undefined);
  }

  /** Ends the test and keeps its result. Does nothing when none is running. */
  stop(): void {
    if (!this.run) return;
    this.finish();
    this.emit('change', undefined);
  }

  live(): LiveComparison | undefined {
    const run = this.run;
    if (!run) return undefined;
    const elapsed = (this.now() - run.start) / 1000;
    const rows = alignSeconds(run.trainerSeries, run.meterSeries, Math.floor(elapsed));
    return { ...liveFigures(rows), trainerLabel: run.trainer.label, meterLabel: run.meter.label, elapsed };
  }

  private finish(): void {
    const run = this.run!;
    this.run = undefined;
    run.cleanups.forEach((fn) => fn());
    const seconds = Math.floor((this.now() - run.start) / 1000);
    const rows = alignSeconds(run.trainerSeries, run.meterSeries, seconds);
    const delay = findDelay(rows);
    this.last = {
      trainerLabel: run.trainer.label,
      meterLabel: run.meter.label,
      startedAt: run.startedAt,
      seconds,
      rows,
      delay,
      stats: compareStats(rows, delay),
      csv: toCsv(run.trainerSeries, run.meterSeries, seconds),
    };
  }
}

/** The page's one comparison: it outlives tab switches, and a reload ends it. */
export const powerComparison = new PowerComparison();
