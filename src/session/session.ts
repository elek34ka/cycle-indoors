import { Emitter } from '../core/pubsub';
import { clamp } from '../core/format';
import { settings } from '../core/settings';
import { courseStore } from '../activity/course-store';
import type { CoursePosition } from '../activity/course';
import { hub, type DeviceHub } from '../devices/hub';
import { DEFAULT_BIKE, stepSpeed } from '../devices/physics';
import type { Telemetry } from '../devices/types';
import { segmentAt, targetRatioAt, type Segment, type Workout } from '../workout/types';
import type { Sample } from './metrics';
import { SPIN_DOWN_IDLE, isActive, spinDownReduce, type SpinDownEvent, type SpinDownState } from './spin-down';
import { createZeroMemory, type ZeroMemory } from '../devices/zero-memory';
import { ZERO_IDLE, isZeroing, zeroReduce, type ZeroEvent, type ZeroState } from './power-zero';
import { parseCrankLength } from './crank-length';
import { GEAR_COUNT, GEAR_RATIOS, SIM_CRR, SIM_CW, brakeGrade, flywheelSpeed, nearestGear, realRatio } from './gears';

export type SessionState = 'idle' | 'running' | 'paused' | 'finished';
export type RideMode = 'erg' | 'free';
/** What the trainer is told to hold: a power target (ERG) or a gradient (simulation). */
export type ControlMode = 'power' | 'grade';
/** In free riding, whether the rider holds a gradient or a power of their choosing. */
export type FreeTarget = 'grade' | 'power';

/** Below this the rider is coasting or stopping, not pedalling a gear. */
const MIN_PEDALLING_RPM = 30;
/** Seconds: one rpm of jitter moves the brake by ~0.3 % in the hardest gears. */
const CADENCE_TAU = 2;

/** Typed power targets, watts. Below 25 W a trainer cannot hold anything useful. */
export const MIN_TARGET_WATTS = 25;
export const MAX_TARGET_WATTS = 2000;

export interface Lap { index: number; startTime: number; endTime: number; label: string; }

export interface SessionSnapshot {
  state: SessionState;
  mode: RideMode;
  /** the mode actually in force — a FreeRide block overrides ERG */
  effectiveMode: RideMode;
  workout?: Workout;
  elapsed: number;
  remaining?: number;
  segment?: Segment;
  segmentIndex: number;
  segmentElapsed: number;
  segmentRemaining: number;
  nextSegment?: Segment;
  /** the power target in force: an override, the free watts, or the workout's × bias; 0 when a gradient is held */
  targetPower: number;
  /** what is sent to the trainer. Unlike effectiveMode, free riding at a chosen power is 'power'. */
  controlMode: ControlMode;
  /** watts the rider typed for the current ERG block, in force until the block ends */
  blockOverride?: number;
  freeTarget: FreeTarget;
  /** the free-riding power target, once the rider has chosen Watts */
  freePower?: number;
  targetCadence?: number;
  live: Telemetry;
  /** display average over settings.smoothPowerSeconds (3 s by default) */
  smoothedPower?: number;
  smoothedHeartRate?: number;
  avgPower?: number;
  avgHeartRate?: number;
  lapAvgPower?: number;
  lapAvgHeartRate?: number;
  /** km/h, like Telemetry.speed. On a loaded route, or with virtual shifting
   *  on, this is the virtual speed from power and gradient, not what the
   *  trainer reports. */
  speed?: number;
  distance: number;
  ergBias: number;
  /** the gradient the rider dialled in */
  grade: number;
  /** the road's gradient being ridden (the course's, when following one). In a
   *  virtual gear the trainer is sent another one: see brakeGradeFor. */
  effectiveGrade: number;
  followCourse: boolean;
  /** the workout has run out and the ride has carried on as a free ride */
  workoutComplete: boolean;
  /** whether this ride's data has been written out to a .fit file */
  exported: boolean;
  /** false when no connected trainer accepts commands — ERG is then advisory */
  canControlTrainer: boolean;
  coursePosition?: CoursePosition;
  /** the virtual gear in force; absent while shifting is off or not set up,
   *  watts are held, or no trainer can be controlled */
  gear?: { number: number; count: number; ratio: number };
  message?: string;
  samples: readonly Sample[];
  laps: readonly Lap[];
}

type SessionEvents = {
  tick: SessionSnapshot;
  state: SessionState;
  workout: Workout | undefined;
  segment: { segment: Segment | undefined; index: number };
  message: string;
  finished: SessionSnapshot;
  calibration: SpinDownState;
  zeroing: ZeroState;
};

/** Collapses rapid target changes into at most one trainer write per interval.
 *  Harmless with the mock; essential over BLE, where a flooded control point
 *  makes trainers drop commands. */
class CommandQueue {
  private pending: (() => Promise<void>) | undefined;
  private lastRun = -Infinity;
  private timer: number | undefined;

  constructor(private minIntervalMs: number, private readonly now: () => number) {}

  push(task: () => Promise<void>): void {
    this.pending = task;
    if (this.timer !== undefined) return;
    const wait = this.minIntervalMs - (this.now() - this.lastRun);
    // Straight away when the slot is free: a hidden tab can hold even a
    // zero-delay timer for up to a minute.
    if (wait <= 0) this.run();
    else this.timer = window.setTimeout(this.run, wait);
  }

  /** Sends a waiting command whose interval has passed, for when its timer is
   *  being held back by background throttling. */
  flush(): void {
    if (this.pending && this.now() - this.lastRun >= this.minIntervalMs) this.run();
  }

  private run = (): void => {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const next = this.pending;
    this.pending = undefined;
    this.lastRun = this.now();
    next?.().catch((err) => console.warn('trainer command failed', err));
  };

  clear(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }
}

const SAMPLE_INTERVAL = 1; // second
/** Longest slice of ride time simulated at once; `stepSpeed` needs short steps. */
const MAX_STEP_SECONDS = 0.5;
/** A longer gap with no advance at all is a suspended machine, not a hidden
 *  tab (Chrome throttles hidden timers to about one a minute), and is not
 *  added to the ride. */
export const MAX_CATCH_UP_SECONDS = 300;
/** Advance rate when frames stop; hidden tabs stretch it to a second or more. */
const BACKGROUND_TICK_MS = 250;
const BUFFER_SECONDS = 31;
const WORKOUT_DONE_MESSAGE = 'Workout complete — free riding from here';
const WORKOUT_DONE_SECONDS = 12;
/** Most spin-downs take 20–40 s; past this, the trainer is not going to answer. */
export const SPIN_DOWN_TIMEOUT_MS = 90_000;
const CALIBRATING_MESSAGE = 'Calibration in progress — finish or cancel it first';
/** A meter that has not answered by now never will (the ATT transaction timeout). */
export const ZERO_TIMEOUT_MS = 30_000;
const ZEROING_MESSAGE = 'A power meter is zeroing — wait for it to finish';
const FINISH_TO_CALIBRATE = 'Finish the ride first to calibrate';
const WAIT_FOR_ZERO = 'Wait for the power meter to finish zeroing';
const FINISH_TO_ZERO = 'Finish the ride first to zero';
const WAIT_FOR_SPIN_DOWN = 'Wait for the trainer calibration to end';
const ANOTHER_ZEROING = 'Another power meter is zeroing';
const FINISH_TO_SET_CRANK = 'Finish the ride first to change it';
const CALIBRATING_SECONDS = 5;

interface RunningTotals { power: number; powerCount: number; hr: number; hrCount: number; }

const emptyTotals = (): RunningTotals => ({ power: 0, powerCount: 0, hr: 0, hrCount: 0 });

const validWatts = (watts: number): boolean =>
  Number.isFinite(watts) && watts >= MIN_TARGET_WATTS && watts <= MAX_TARGET_WATTS;

export class Session extends Emitter<SessionEvents> {
  private state: SessionState = 'idle';
  private mode: RideMode = 'erg';
  private workout: Workout | undefined;
  private elapsed = 0;
  private distance = 0;
  /** m/s from power, on a route or with virtual shifting; undefined until the next frame seeds it */
  private virtualSpeed: number | undefined;
  private ergBias = 1;
  private grade = 0;
  private follow = false;
  /** a typed target for one ERG block, identified by its segment index */
  private override: { segmentIndex: number; watts: number } | undefined;
  private freeTarget: FreeTarget = 'grade';
  private freePower: number | undefined;
  private samples: Sample[] = [];
  private laps: Lap[] = [];
  private lapStart = 0;
  private lapLabel = 'Lap 1';
  private live: Telemetry = {};
  private powerBuffer: { t: number; value: number }[] = [];
  private hrBuffer: { t: number; value: number }[] = [];
  private sessionTotals = emptyTotals();
  private lapTotals = emptyTotals();
  private lastFrame: number | undefined;
  private advancing = false;
  private nextSampleAt = SAMPLE_INTERVAL;
  private segmentIndex = -1;
  private completedLoops = 0;
  private pastWorkoutEnd = false;
  private hadControl = false;
  private lastTargetSent: number | undefined;
  private lastGradeSent: number | undefined;
  /** the virtual gear, from 1; undefined until the real gear is known */
  private gear: number | undefined;
  /** the shifting settings the gear was last matched to */
  private gearSetup = '';
  /** rpm over a few seconds of pedalling; undefined until some is reported */
  private pedalCadence: number | undefined;
  private messageUntil = 0;
  private message: string | undefined;
  private firedEvents = new Set<number>();
  private commands: CommandQueue;
  private raf: number | undefined;
  private timer: number | undefined;
  private readonly unsubscribe: (() => void)[] = [];
  private spinDown: SpinDownState = SPIN_DOWN_IDLE;
  /** bumped per calibration, so a slow answer to an abandoned one is ignored */
  private spinDownRun = 0;
  private spinDownWatch: (() => void)[] = [];
  private zeroState: ZeroState = ZERO_IDLE;
  /** bumped per zero, so a slow answer to an abandoned one is ignored */
  private zeroRun = 0;
  private zeroWatch: (() => void)[] = [];
  startedAt: Date | undefined;
  /** set once the rider has downloaded this ride, so it can be discarded safely */
  exported = false;

  constructor(
    private readonly devices: DeviceHub,
    private readonly spinDownTimeoutMs = SPIN_DOWN_TIMEOUT_MS,
    /** the session's clock in ms; tests pass a fake one to skip time without waiting */
    private readonly now: () => number = () => performance.now(),
    /** where each power meter's last zero is kept */
    private readonly zeroMemory: ZeroMemory = createZeroMemory(),
    private readonly zeroTimeoutMs = ZERO_TIMEOUT_MS,
  ) {
    super();
    this.commands = new CommandQueue(500, this.now);
    // Sensor notifications keep arriving in a hidden tab, where frames stop
    // and timers are throttled, so each one also moves the ride along.
    this.unsubscribe.push(this.devices.on('telemetry', (t) => { this.live = t; this.advance(); }));
    this.syncGear();
    this.unsubscribe.push(settings.on('change', () => this.syncGear()));
    // A new or removed route restarts the virtual speed from what the sensors say.
    courseStore.on('course', (course) => {
      this.virtualSpeed = undefined;
      // Riding a route means riding its hills, so a new route is followed
      // until the rider says otherwise.
      this.follow = course !== undefined;
      this.lastGradeSent = undefined;
      if (this.state === 'running') this.pushTrainerCommand(true);
    });
    this.loop();
    this.timer = window.setInterval(() => this.advance(), BACKGROUND_TICK_MS);
    // Catch up the moment the rider comes back, not on the next sensor packet.
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  // ---- queries -------------------------------------------------------------

  get snapshot(): SessionSnapshot {
    // Past the last block the workout is over, but the ride is not: it carries
    // on as a free ride until the rider finishes it.
    const complete = this.workout !== undefined && this.elapsed >= this.workout.duration;
    const segment = this.workout && !complete ? segmentAt(this.workout, this.elapsed) : undefined;
    const next = segment && this.workout ? this.workout.segments[segment.index + 1] : undefined;
    const effectiveMode: RideMode = this.mode === 'free' || complete ? 'free' : (segment?.mode ?? 'free');
    const coursePosition = courseStore.current?.at(this.distance);
    const courseGrade = this.follow ? coursePosition?.gradient : undefined;
    const controlMode = this.controlMode(effectiveMode);

    return {
      state: this.state,
      mode: this.mode,
      effectiveMode,
      workout: this.workout,
      elapsed: this.elapsed,
      remaining: this.workout && !complete ? Math.max(0, this.workout.duration - this.elapsed) : undefined,
      segment,
      segmentIndex: segment?.index ?? -1,
      segmentElapsed: segment ? this.elapsed - segment.start : 0,
      segmentRemaining: segment ? Math.max(0, segment.start + segment.duration - this.elapsed) : 0,
      nextSegment: next,
      targetPower: this.targetPower(),
      controlMode,
      blockOverride: this.activeOverride()?.watts,
      freeTarget: this.freeTarget,
      freePower: this.freePower,
      targetCadence: segment?.cadence,
      live: this.live,
      smoothedPower: this.smoothed(this.powerBuffer, this.live.power),
      smoothedHeartRate: this.smoothed(this.hrBuffer, this.live.heartRate),
      avgPower: this.sessionTotals.powerCount ? this.sessionTotals.power / this.sessionTotals.powerCount : undefined,
      avgHeartRate: this.sessionTotals.hrCount ? this.sessionTotals.hr / this.sessionTotals.hrCount : undefined,
      lapAvgPower: this.lapTotals.powerCount ? this.lapTotals.power / this.lapTotals.powerCount : undefined,
      lapAvgHeartRate: this.lapTotals.hrCount ? this.lapTotals.hr / this.lapTotals.hrCount : undefined,
      speed: this.currentSpeed(),
      distance: this.distance,
      ergBias: this.ergBias,
      grade: this.grade,
      effectiveGrade: courseGrade ?? this.grade,
      followCourse: this.follow,
      workoutComplete: complete,
      exported: this.exported,
      canControlTrainer: this.devices.control !== undefined,
      coursePosition,
      gear: controlMode === 'grade' && this.shiftingRatio() !== undefined && this.gear !== undefined
        ? { number: this.gear, count: GEAR_COUNT, ratio: GEAR_RATIOS[this.gear - 1] }
        : undefined,
      message: this.message,
      samples: this.samples,
      laps: this.laps,
    };
  }

  /** The ERG segment in force now, if any: a workout running, not complete,
   *  not switched to Free, and the current block not a FreeRide. */
  private ergSegment(): Segment | undefined {
    if (!this.workout || this.mode === 'free') return undefined;
    if (this.elapsed >= this.workout.duration) return undefined;
    const segment = segmentAt(this.workout, this.elapsed);
    return segment && segment.mode !== 'free' ? segment : undefined;
  }

  /** The block override, only while its own block is the ERG block in force. */
  private activeOverride(): { segmentIndex: number; watts: number } | undefined {
    const segment = this.ergSegment();
    return segment && this.override?.segmentIndex === segment.index ? this.override : undefined;
  }

  private controlMode(effectiveMode: RideMode): ControlMode {
    return effectiveMode === 'erg' || this.freeTarget === 'power' ? 'power' : 'grade';
  }

  targetPower(): number {
    const segment = this.ergSegment();
    if (!segment) {
      // Free riding: a gradient, unless the rider chose to hold a power.
      return this.freeTarget === 'power' ? this.freePower ?? 0 : 0;
    }
    const override = this.activeOverride();
    if (override) return override.watts;
    const ratio = targetRatioAt(segment, this.elapsed);
    if (ratio === undefined) return 0;
    const ftp = this.workout!.ftpOverride ?? settings.current.ftp;
    return Math.round(ratio * ftp * this.ergBias);
  }

  /** km/h: the virtual speed on a route or when shifting, the sensors' otherwise. */
  private currentSpeed(): number | undefined {
    if (this.virtualSpeed !== undefined && (courseStore.current || this.shiftingRatio() !== undefined)) return this.virtualSpeed * 3.6;
    return this.live.speed;
  }

  /**
   * Speed over the next dt seconds, in km/h. On a route it comes from power and
   * the gradient under the wheels, in every mode, so climbs are ridden at
   * climbing speed even when ERG holds the brake at a flat-road target. With
   * virtual shifting on it comes from power without a route too, because the
   * flywheel only knows the real gear. Nothing here is sent to the trainer.
   */
  private advanceSpeed(dt: number): number {
    const course = courseStore.current;
    if (!course && this.shiftingRatio() === undefined) {
      this.virtualSpeed = undefined;
      return this.live.speed ?? 0;
    }
    const { riderWeight, bikeWeight } = settings.current;
    const grade = course ? course.at(this.distance).gradient : this.dialledGrade();
    this.virtualSpeed = stepSpeed(
      this.virtualSpeed ?? (this.live.speed ?? 0) / 3.6,
      this.live.power ?? 0,
      dt,
      { ...DEFAULT_BIKE, mass: riderWeight + bikeWeight, grade },
    );
    return this.virtualSpeed * 3.6;
  }

  /** The gradient ridden without a route: the slider's, or flat while watts are held. */
  private dialledGrade(): number {
    const held = this.ergSegment() !== undefined || this.freeTarget === 'power';
    return held ? 0 : this.grade;
  }

  // ---- virtual gears --------------------------------------------------------

  /** The real gear's ratio while virtual shifting can work: switched on, both
   *  tooth counts entered, and a trainer that takes commands. */
  private shiftingRatio(): number | undefined {
    const { virtualShifting, chainringTeeth, sprocketTeeth } = settings.current;
    if (!virtualShifting || this.devices.control === undefined) return undefined;
    return realRatio(chainringTeeth, sprocketTeeth);
  }

  /** Follow the shifting settings: between rides a new real gear starts in the
   *  virtual gear nearest to it; mid-ride the rider's gear stays. */
  private syncGear(): void {
    const { virtualShifting, chainringTeeth, sprocketTeeth } = settings.current;
    const setup = `${virtualShifting} ${chainringTeeth}/${sprocketTeeth}`;
    if (setup === this.gearSetup) return;
    this.gearSetup = setup;
    const real = realRatio(chainringTeeth, sprocketTeeth);
    const riding = this.state === 'running' || this.state === 'paused';
    if (real !== undefined && (this.gear === undefined || !riding)) this.gear = nearestGear(real);
    if (this.state === 'running') this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /** One gear harder (1) or easier (-1). Does nothing at either end, or while
   *  no virtual gear is in force. */
  shift(step: 1 | -1): void {
    const gear = this.snapshot.gear;
    if (!gear) return;
    const next = clamp(gear.number + step, 1, GEAR_COUNT);
    if (next === gear.number) return;
    this.gear = next;
    // Paused, the brake is released; resuming sends the gradient for this gear.
    if (this.state === 'running') this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /** Average the cadence the brake follows. Coasting keeps the last value, so
   *  the brake does not let go between pedal strokes. */
  private trackCadence(dt: number): void {
    const cadence = this.live.cadence;
    if (cadence === undefined) { this.pedalCadence = undefined; return; }
    if (cadence < MIN_PEDALLING_RPM) return;
    this.pedalCadence = this.pedalCadence === undefined
      ? cadence
      : this.pedalCadence + (cadence - this.pedalCadence) * (1 - Math.exp(-dt / CADENCE_TAU));
  }

  /** What to send for a road gradient: itself, or what makes the real gear feel
   *  like the virtual one. */
  private brakeGradeFor(road: number, gear: SessionSnapshot['gear']): number {
    const real = this.shiftingRatio();
    if (!gear || real === undefined) return road;
    const { riderWeight, bikeWeight, wheelCircumference } = settings.current;
    // Without a cadence sensor, the trainer's own speed is the flywheel's.
    const flywheel = this.pedalCadence !== undefined
      ? flywheelSpeed(this.pedalCadence, real, wheelCircumference)
      : (this.live.speed ?? 0) / 3.6;
    return brakeGrade(road, gear.ratio, real, flywheel, riderWeight + bikeWeight);
  }

  private smoothed(buffer: { t: number; value: number }[], latest: number | undefined): number | undefined {
    if (latest === undefined) return undefined;
    const window = settings.current.smoothPowerSeconds;
    if (window <= 0 || buffer.length === 0) return Math.round(latest);
    const cutoff = this.now() - window * 1000;
    let sum = 0;
    let count = 0;
    for (let i = buffer.length - 1; i >= 0 && buffer[i].t >= cutoff; i--) {
      sum += buffer[i].value;
      count++;
    }
    return count ? Math.round(sum / count) : Math.round(latest);
  }

  // ---- calibration ---------------------------------------------------------

  get calibration(): SpinDownState { return this.spinDown; }

  /** Whether the trainer can be calibrated now. */
  get canCalibrate(): boolean {
    return this.whyNoCalibration === undefined;
  }

  /** Why a spin-down cannot start now, or undefined when it can. */
  get whyNoCalibration(): string | undefined {
    if (this.state === 'running' || this.state === 'paused') return FINISH_TO_CALIBRATE;
    if (isZeroing(this.zeroState)) return WAIT_FOR_ZERO;
    if (isActive(this.spinDown)) return 'Calibration is already running';
    return undefined;
  }

  /**
   * Run a spin-down on the active trainer. Only between rides: the session
   * writes nothing to the trainer while idle or finished, and refuses to start
   * a ride until the spin-down ends, so the two never share the brake.
   * Resolves once the trainer has answered the request; the result arrives
   * later on the 'calibration' event.
   */
  async calibrate(): Promise<void> {
    const refused = this.whyNoCalibration;
    if (refused) throw new Error(refused);
    const trainer = this.devices.trainer;
    const spinDown = this.devices.control?.spinDown;
    if (!trainer || !spinDown) throw new Error('This trainer cannot be calibrated');

    const run = ++this.spinDownRun;
    this.applySpinDown({ type: 'requested' });
    const timer = window.setTimeout(() => this.applySpinDown({ type: 'timeout' }), this.spinDownTimeoutMs);
    this.spinDownWatch = [
      () => clearTimeout(timer),
      // However it ended — a timeout included — the next target needs the
      // trainer put back under control first.
      () => spinDown.end?.(),
      spinDown.onSignal((signal) => this.applySpinDown({ type: 'signal', signal })),
      trainer.onStatus((status) => {
        if (status !== 'connected') this.applySpinDown({ type: 'disconnected' });
      }),
    ];

    try {
      const targets = await spinDown.start();
      if (run === this.spinDownRun) this.applySpinDown({ type: 'accepted', targets });
    } catch (err) {
      if (run === this.spinDownRun) this.applySpinDown({ type: 'refused', reason: (err as Error).message });
    }
  }

  cancelCalibration(): void {
    if (!isActive(this.spinDown)) return;
    const spinDown = this.devices.control?.spinDown;
    this.applySpinDown({ type: 'cancelled' });
    // The row is back to normal whether or not the trainer hears this.
    spinDown?.cancel().catch(() => {});
  }

  /** Clear a finished calibration's result from the trainer row. */
  dismissCalibration(): void {
    this.applySpinDown({ type: 'dismissed' });
  }

  private applySpinDown(event: SpinDownEvent): void {
    const next = spinDownReduce(this.spinDown, event);
    if (next === this.spinDown) return;
    const wasActive = isActive(this.spinDown);
    this.spinDown = next;
    if (wasActive && !isActive(next)) {
      this.spinDownWatch.forEach((stop) => stop());
      this.spinDownWatch = [];
    }
    this.emit('calibration', next);
  }

  // ---- zeroing a power meter -------------------------------------------------

  get zeroing(): ZeroState { return this.zeroState; }

  /** Why no power meter can be zeroed now, or undefined when one can. A meter
   *  expects still cranks, so never with a ride or a spin-down going. */
  get whyNoZero(): string | undefined {
    return this.whyNotStill(FINISH_TO_ZERO)
      ?? (isZeroing(this.zeroState) ? ANOTHER_ZEROING : undefined);
  }

  /** The bike must be still for a meter's own procedures: no ride, and no
   *  spin-down spinning the cranks. `riding` is the reason for the first. */
  private whyNotStill(riding: string): string | undefined {
    if (this.state === 'running' || this.state === 'paused') return riding;
    if (isActive(this.spinDown)) return WAIT_FOR_SPIN_DOWN;
    return undefined;
  }

  get canZero(): boolean { return this.whyNoZero === undefined; }

  /** The last successful zero of a meter, for the row's "today" hint. */
  lastZeroOf(deviceId: string) { return this.zeroMemory.get(deviceId); }

  /**
   * Zero a connected power meter. Only between rides, one meter at a time.
   * Resolves once it has started; the result arrives on the 'zeroing' event.
   */
  async zero(deviceId: string): Promise<void> {
    const refused = this.whyNoZero;
    if (refused) throw new Error(refused);
    const meter = this.devices.find(deviceId);
    const zero = meter?.zero;
    if (!meter || !zero || meter.status !== 'connected') throw new Error('This power meter cannot be zeroed');

    const run = ++this.zeroRun;
    this.applyZero({ type: 'requested', deviceId });
    const timer = window.setTimeout(() => this.applyZero({ type: 'timeout' }), this.zeroTimeoutMs);
    this.zeroWatch = [
      () => clearTimeout(timer),
      meter.onStatus((status) => {
        if (status !== 'connected') this.applyZero({ type: 'disconnected' });
      }),
    ];

    try {
      const { offset } = await zero.start();
      if (run !== this.zeroRun || !isZeroing(this.zeroState)) return;
      const previous = this.zeroMemory.get(deviceId)?.offset;
      this.zeroMemory.set(deviceId, offset === undefined ? { at: Date.now() } : { at: Date.now(), offset });
      this.applyZero({ type: 'answered', offset, previous });
    } catch (err) {
      if (run === this.zeroRun) this.applyZero({ type: 'refused', reason: (err as Error).message });
    }
  }

  /** Clear a finished zero's result from the meter's row. */
  dismissZero(): void {
    this.applyZero({ type: 'dismissed' });
  }

  private applyZero(event: ZeroEvent): void {
    const next = zeroReduce(this.zeroState, event);
    if (next === this.zeroState) return;
    const was = isZeroing(this.zeroState);
    this.zeroState = next;
    if (was && !isZeroing(next)) {
      this.zeroWatch.forEach((stop) => stop());
      this.zeroWatch = [];
    }
    this.emit('zeroing', next);
  }

  // ---- a power meter's crank length -----------------------------------------

  /** Why no crank length can be changed now, or undefined when it can. The
   *  standard asks for the bike to be still, and a zero expects still cranks. */
  get whyNoCrankChange(): string | undefined {
    return this.whyNotStill(FINISH_TO_SET_CRANK)
      ?? (isZeroing(this.zeroState) ? WAIT_FOR_ZERO : undefined);
  }

  /**
   * Write a crank length into a connected meter and read it back. Takes the
   * rider's entry, so nothing out of range ever reaches the meter. Resolves
   * with what was sent and what the meter now reports; rejects with the
   * reason it was not done. Quick, and blocks nothing else, so unlike a zero
   * it keeps no state here: the row shows the result.
   */
  async changeCrankLength(deviceId: string, entry: string | number): Promise<{ sent: number; reported?: number }> {
    const refused = this.whyNoCrankChange;
    if (refused) throw new Error(refused);
    const meter = this.devices.find(deviceId);
    const crank = meter?.crank;
    if (!meter || !crank || meter.status !== 'connected') throw new Error('This power meter has no crank length to set');
    const parsed = parseCrankLength(String(entry));
    if ('error' in parsed) throw new Error(parsed.error);
    const reported = await crank.set(parsed.mm);
    return { sent: parsed.mm, reported };
  }

  // ---- workout -------------------------------------------------------------

  loadWorkout(workout: Workout | undefined): void {
    if (this.state === 'running') this.pause();
    this.workout = workout;
    this.override = undefined;
    this.elapsed = 0;
    this.segmentIndex = -1;
    this.pastWorkoutEnd = false;
    this.firedEvents.clear();
    this.nextSampleAt = SAMPLE_INTERVAL;
    if (this.state !== 'idle') this.resetRide();
    this.emit('workout', workout);
    this.emit('tick', this.snapshot);
  }

  // ---- controls ------------------------------------------------------------

  start(): void {
    if (this.state === 'running') return;
    // A target sent now would land in the middle of the trainer's spin-down.
    // A meter zeroing expects still cranks; a ride would spoil the zero.
    const busy = isActive(this.spinDown) ? CALIBRATING_MESSAGE
      : isZeroing(this.zeroState) ? ZEROING_MESSAGE
      : undefined;
    if (busy) {
      this.message = busy;
      this.messageUntil = this.now() + CALIBRATING_SECONDS * 1000;
      this.emit('message', busy);
      return;
    }
    if (this.state === 'finished' || this.state === 'idle') this.resetRide();
    this.startedAt ??= new Date();
    this.setState('running');
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.setState('paused');
  }

  toggle(): void {
    if (this.state === 'running') this.pause(); else this.start();
  }

  finish(): SessionSnapshot {
    this.commands.clear();
    const control = this.devices.control;
    control?.setTargetPower(0).catch(() => {});
    control?.stop?.().catch(() => {});
    this.closeLap('end');
    this.setState('finished');
    const snap = this.snapshot;
    this.emit('finished', snap);
    return snap;
  }

  reset(): void {
    this.resetRide();
    this.setState('idle');
  }

  private resetRide(): void {
    this.override = undefined;
    this.elapsed = 0;
    this.distance = 0;
    this.virtualSpeed = undefined;
    this.pedalCadence = undefined;
    this.samples = [];
    this.laps = [];
    this.lapStart = 0;
    this.lapLabel = 'Lap 1';
    this.powerBuffer = [];
    this.hrBuffer = [];
    this.sessionTotals = emptyTotals();
    this.lapTotals = emptyTotals();
    this.nextSampleAt = SAMPLE_INTERVAL;
    this.segmentIndex = -1;
    this.completedLoops = 0;
    this.pastWorkoutEnd = false;
    this.exported = false;
    this.lastTargetSent = undefined;
    this.lastGradeSent = undefined;
    this.firedEvents.clear();
    this.startedAt = undefined;
    this.message = undefined;
  }

  /** Whether a trainer is connected that this app can actually command. */
  get canControlTrainer(): boolean {
    return this.devices.control !== undefined;
  }

  setMode(mode: RideMode): void {
    this.mode = mode;
    this.lastTargetSent = undefined;
    this.lastGradeSent = undefined;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  setErgBias(bias: number): void {
    // An override is exact watts; bias waits, unchanged, for the block to end.
    if (this.activeOverride()) return;
    this.ergBias = clamp(bias, 0.5, 1.5);
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  nudgeBias(delta: number): void { this.setErgBias(this.ergBias + delta); }

  setGrade(grade: number): void {
    this.grade = clamp(grade, -10, 20);
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /**
   * Hold `watts` for the rest of the current ERG block instead of the
   * workout's target × bias; undefined clears it. Refused (false) outside an
   * ERG block or outside MIN_TARGET_WATTS..MAX_TARGET_WATTS.
   */
  setBlockOverride(watts: number | undefined): boolean {
    if (watts === undefined) {
      if (!this.override) return true;
      this.override = undefined;
    } else {
      const segment = this.ergSegment();
      if (!segment || !validWatts(watts)) return false;
      this.override = { segmentIndex: segment.index, watts: Math.round(watts) };
    }
    this.lastTargetSent = undefined;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
    return true;
  }

  /** Whether free riding holds a gradient or a power. Choosing power for the
   *  first time starts it at 60 % of FTP, to the nearest 5 W. */
  setFreeTarget(target: FreeTarget): void {
    this.freeTarget = target;
    if (target === 'power') this.freePower ??= Math.round((0.6 * settings.current.ftp) / 5) * 5;
    this.lastTargetSent = undefined;
    this.lastGradeSent = undefined;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /** The free-riding power target. Refused (false) outside MIN..MAX_TARGET_WATTS. */
  setFreePower(watts: number): boolean {
    if (!validWatts(watts)) return false;
    this.freePower = Math.round(watts);
    this.lastTargetSent = undefined;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
    return true;
  }

  /** In free mode, take the gradient from the loaded route instead of the slider. */
  setFollowCourse(follow: boolean): void {
    this.follow = follow;
    this.lastGradeSent = undefined;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /** Moves the workout clock forward by `seconds`, never past the workout's end.
   *  The clock only ever moves forward on request: a backward seek, or any seek
   *  once the workout has run out, leaves it where it is. */
  seek(seconds: number): void {
    if (!this.workout || seconds <= 0 || this.elapsed >= this.workout.duration) return;
    this.jumpTo(Math.min(this.elapsed + seconds, this.workout.duration));
  }

  /** Moves to the start of the next block, or to the workout's end from the last. */
  skipToNextBlock(): void {
    // past the end segmentAt still answers with the last block, whose "next" is
    // the end itself, which would be a step back
    if (!this.workout || this.elapsed >= this.workout.duration) return;
    const current = segmentAt(this.workout, this.elapsed);
    if (!current) return;
    const next = this.workout.segments[current.index + 1];
    this.jumpTo(next ? next.start : this.workout.duration);
  }

  private jumpTo(seconds: number): void {
    this.elapsed = seconds;
    this.nextSampleAt = Math.ceil(seconds / SAMPLE_INTERVAL) * SAMPLE_INTERVAL;
    this.pushTrainerCommand(true);
    this.emit('tick', this.snapshot);
  }

  /** Called once the rider has downloaded the ride, so discarding it is safe. */
  markExported(): void {
    this.exported = true;
    this.emit('tick', this.snapshot);
  }

  markLap(label?: string): void {
    this.closeLap(label ?? `Lap ${this.laps.length + 1}`);
  }

  private closeLap(label: string): void {
    if (this.elapsed - this.lapStart < 1) return;
    this.laps.push({ index: this.laps.length, startTime: this.lapStart, endTime: this.elapsed, label: this.lapLabel });
    this.lapStart = this.elapsed;
    this.lapLabel = label === 'end' ? `Lap ${this.laps.length + 1}` : label;
    this.lapTotals = emptyTotals();
  }

  // ---- loop ----------------------------------------------------------------

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    this.advance();
  };

  /**
   * Brings the ride up to the clock. Hidden tabs get no animation frames and
   * throttled timers, so the gap since the last call can be many seconds; it
   * is walked in short steps so speed integration, samples, laps and targets
   * land where they would have had the tab stayed visible. A gap too long to
   * be throttling (the machine slept) is not credited at all.
   */
  advance(now = this.now()): void {
    if (this.advancing) return;
    this.advancing = true;
    try {
      this.fillBuffer(this.powerBuffer, this.live.power, now);
      this.fillBuffer(this.hrBuffer, this.live.heartRate, now);

      // A trainer that connects — or comes back after a dropout — mid-ride needs
      // to be told the current target, or it keeps whatever its brake was on.
      const controlAvailable = this.devices.control !== undefined;
      if (controlAvailable !== this.hadControl) {
        this.hadControl = controlAvailable;
        if (controlAvailable && this.state === 'running') this.pushTrainerCommand(true);
      }

      const from = this.lastFrame ?? now;
      const gap = (now - from) / 1000;
      if (gap > 0 && gap <= MAX_CATCH_UP_SECONDS) {
        const steps = Math.ceil(gap / MAX_STEP_SECONDS);
        for (let i = 0; i < steps; i++) this.step(gap / steps);
      }
      this.lastFrame = now;

      this.commands.flush();
      if (this.message && now > this.messageUntil) this.message = undefined;
      this.emit('tick', this.snapshot);
    } finally {
      this.advancing = false;
    }
  }

  /** One short slice of ride time. */
  private step(dt: number): void {
    if (this.state === 'running') {
      this.elapsed += dt;
      this.trackCadence(dt);
      this.distance += (this.advanceSpeed(dt) / 3.6) * dt;

      this.detectWorkoutEnd();
      this.detectSegmentChange();
      this.detectCourseLoop();
      this.fireTextEvents();
      this.recordSamples();
      this.pushTrainerCommand(false);
    }
  }

  private onVisibility = (): void => {
    if (document.visibilityState === 'visible') this.advance();
  };

  dispose(): void {
    if (this.raf !== undefined) cancelAnimationFrame(this.raf);
    if (this.timer !== undefined) clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const off of this.unsubscribe.splice(0)) off();
    this.commands.clear();
  }

  private fillBuffer(buffer: { t: number; value: number }[], value: number | undefined, now: number): void {
    if (value === undefined) return;
    buffer.push({ t: now, value });
    const cutoff = now - BUFFER_SECONDS * 1000;
    while (buffer.length && buffer[0].t < cutoff) buffer.shift();
  }

  /**
   * Crossing the end of the workout, in either direction. The ride keeps going
   * — ERG hands over to free riding — so this only switches the trainer over
   * and marks the boundary with a lap.
   */
  private detectWorkoutEnd(): void {
    const complete = this.workout !== undefined && this.elapsed >= this.workout.duration;
    if (complete === this.pastWorkoutEnd) return;
    this.pastWorkoutEnd = complete;
    this.lastTargetSent = undefined;
    this.lastGradeSent = undefined;
    if (complete) {
      this.closeLap('Free ride');
      this.message = WORKOUT_DONE_MESSAGE;
      this.messageUntil = this.now() + WORKOUT_DONE_SECONDS * 1000;
      this.emit('message', WORKOUT_DONE_MESSAGE);
    }
    this.pushTrainerCommand(true);
  }

  private detectSegmentChange(): void {
    if (!this.workout || this.pastWorkoutEnd) return;
    const segment = segmentAt(this.workout, this.elapsed);
    const index = segment?.index ?? -1;
    if (index === this.segmentIndex) return;
    if (this.segmentIndex >= 0) this.closeLap(segment?.label ?? 'Lap');
    this.segmentIndex = index;
    // An override belongs to the block it was typed in.
    if (this.override && this.override.segmentIndex !== index) this.override = undefined;
    this.lastTargetSent = undefined;
    this.emit('segment', { segment, index });
  }

  /** A completed lap of the route is a lap, the same as a workout block change. */
  private detectCourseLoop(): void {
    const course = courseStore.current;
    if (!course || course.totalDistance <= 0) return;
    const loops = Math.floor(this.distance / course.totalDistance);
    if (loops <= this.completedLoops) return;
    this.completedLoops = loops;
    this.closeLap(`Loop ${loops + 1}`);
  }

  private fireTextEvents(): void {
    if (!this.workout) return;
    for (const event of this.workout.textEvents) {
      if (this.firedEvents.has(event.time) || this.elapsed < event.time) continue;
      if (this.elapsed > event.time + event.duration) { this.firedEvents.add(event.time); continue; }
      this.firedEvents.add(event.time);
      this.message = event.message;
      this.messageUntil = this.now() + event.duration * 1000;
      this.emit('message', event.message);
    }
  }

  private recordSamples(): void {
    while (this.elapsed >= this.nextSampleAt) {
      const power = Math.round(this.live.power ?? 0);
      const heartRate = this.live.heartRate;
      // When a route is loaded, every second is stamped with where on it the
      // rider has got to, so the exported ride carries a real GPS track.
      const position = courseStore.current?.at(this.distance);
      this.samples.push({
        t: this.nextSampleAt,
        power,
        targetPower: this.targetPower(),
        heartRate,
        cadence: this.live.cadence,
        speed: this.currentSpeed(),
        distance: this.distance,
        lat: position?.lat,
        lon: position?.lon,
        altitude: position?.ele,
      });
      for (const totals of [this.sessionTotals, this.lapTotals]) {
        totals.power += power;
        totals.powerCount++;
        if (heartRate !== undefined && heartRate > 0) { totals.hr += heartRate; totals.hrCount++; }
      }
      this.nextSampleAt += SAMPLE_INTERVAL;
    }
  }

  /** Send ERG target or simulated grade when it has actually moved. */
  private pushTrainerCommand(force: boolean): void {
    const control = this.devices.control;
    if (!control) return;
    const snap = this.snapshot;

    if (snap.controlMode === 'power') {
      const target = snap.targetPower;
      if (force || this.lastTargetSent === undefined || Math.abs(target - this.lastTargetSent) >= 1) {
        this.lastTargetSent = target;
        this.lastGradeSent = undefined;
        this.commands.push(() => control.setTargetPower(target));
      }
      return;
    }

    const grade = this.brakeGradeFor(snap.effectiveGrade, snap.gear);
    if (force || this.lastGradeSent === undefined || Math.abs(grade - this.lastGradeSent) >= 0.1) {
      this.lastGradeSent = grade;
      this.lastTargetSent = undefined;
      this.commands.push(() => control.setSimulation({
        grade,
        crr: SIM_CRR,
        cw: SIM_CW,
        windSpeed: 0,
      }));
    }
  }

  private setState(state: SessionState): void {
    if (this.state === state) return;
    this.state = state;
    // Time before this moment was not ridden, however stale the last advance.
    if (state === 'running') this.lastFrame = this.now();
    if (state === 'running') this.pushTrainerCommand(true);
    if (state === 'paused') {
      const control = this.devices.control;
      control?.setTargetPower(0).catch(() => {});
      this.lastTargetSent = undefined;
    }
    this.emit('state', state);
    this.emit('tick', this.snapshot);
  }
}

export const session = new Session(hub);
