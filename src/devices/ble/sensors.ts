import { settings } from '../../core/settings';
import type { PowerMeterCrank, PowerMeterZero } from '../types';
import { BleDevice, writeAcknowledged } from './ble-device';
import { BODY_SENSOR_LOCATION, CHARACTERISTIC, SERVICE } from './uuids';
import {
  parseCsc, parseCyclingPower, parseCyclingPowerFeature, parseHeartRate, type CyclingPowerFeatures,
} from './parsers';
import {
  CyclingPowerControlPoint, NO_ANSWER, cpsOpcodeName, crankLengthOf, encodeOffsetCompensation,
  encodeRequestCrankLength, encodeSetCrankLength, failureReason, offsetOf, parseCpsResponse,
} from './cps-control';

/** Crank length exchanges are quick; never let one hold the queue for long. */
const CRANK_TIMEOUT_MS = 5000;
import { bleLog } from './log';
import { CrankCadenceTracker, WheelSpeedTracker } from './revolutions';

export class BleHeartRateMonitor extends BleDevice {
  location: string | undefined;
  contactDetected: boolean | undefined;

  constructor(bt: BluetoothDevice) {
    super(bt, bt.name ?? 'Heart rate monitor', ['heartRate']);
  }

  protected override async subscribe(server: BluetoothRemoteGATTServer): Promise<void> {
    const location = await this.readOnce(server, SERVICE.heartRate, CHARACTERISTIC.bodySensorLocation);
    if (location) this.location = BODY_SENSOR_LOCATION[location.getUint8(0)];

    const subscribed = await this.notifyOn(
      server, SERVICE.heartRate, CHARACTERISTIC.heartRateMeasurement,
      (view) => {
        const data = parseHeartRate(view);
        this.contactDetected = data.contactDetected;
        // A strap reporting "no skin contact" sends a stale number; drop it.
        if (data.contactDetected === false) return;
        this.emitTelemetry({ heartRate: data.heartRate });
      },
    );
    if (!subscribed) throw new Error('This device has no Heart Rate Measurement characteristic');
  }
}

/** Cycling Power Service: power, plus cadence from the crank and speed from the
 *  wheel when the meter reports them. */
export class BlePowerMeter extends BleDevice {
  private cadence = new CrankCadenceTracker();
  private wheel = new WheelSpeedTracker(2048);
  reportsCadence = false;
  reportsWheel = false;
  features: CyclingPowerFeatures | undefined;
  hasControlPoint = false;
  private controlPoint: CyclingPowerControlPoint | undefined;
  private crankLength: number | undefined;
  private crankReading = false;
  /** how long a crank length exchange may take; tests shorten it */
  crankTimeoutMs = CRANK_TIMEOUT_MS;
  /** how long a zero may take; the control point's own long wait unless a test shortens it */
  zeroTimeoutMs: number | undefined;

  private readonly crankApi: PowerMeterCrank = (() => {
    const meter = this;
    return {
      get lengthMm() { return meter.crankLength; },
      get reading() { return meter.crankReading; },
      get torqueBased() { return meter.features?.measurementContext === 'torque'; },
      async set(mm: number) {
        const point = meter.controlPoint;
        if (!point) throw new Error(`${meter.label} has no control point`);
        const response = await point.request(encodeSetCrankLength(mm), meter.crankTimeoutMs);
        if (!response) throw new Error(NO_ANSWER);
        if (!response.ok) throw new Error(response.text);
        // The meter is the only source of truth: show what it now holds.
        return meter.readCrankLength(point);
      },
    };
  })();

  private readonly zeroApi: PowerMeterZero = {
    start: async () => {
      const point = this.controlPoint;
      if (!point) throw new Error(`${this.label} has no control point`);
      const enhanced = this.features?.enhancedOffsetCompensation === true;
      const response = await point.request(encodeOffsetCompensation(enhanced), this.zeroTimeoutMs);
      if (!response) throw new Error(NO_ANSWER);
      if (!response.ok) throw new Error(failureReason(response));
      return { offset: offsetOf(response) };
    },
  };

  constructor(bt: BluetoothDevice) {
    super(bt, bt.name ?? 'Power meter', ['power', 'cadence', 'speed']);
  }

  protected override async subscribe(server: BluetoothRemoteGATTServer): Promise<void> {
    this.cadence.reset();
    this.wheel.reset();
    const subscribed = await this.notifyOn(
      server, SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerMeasurement,
      (view) => {
        const data = parseCyclingPower(view);
        const now = performance.now();
        const telemetry: { power: number; cadence?: number; speed?: number; distance?: number } = { power: data.power };
        if (data.crank) {
          this.reportsCadence = true;
          const rpm = this.cadence.update(data.crank, now);
          if (rpm !== undefined) telemetry.cadence = rpm;
        }
        if (data.wheel) {
          this.reportsWheel = true;
          const update = this.wheel.update(data.wheel, settings.current.wheelCircumference, now);
          if (update.speed !== undefined) telemetry.speed = update.speed;
          telemetry.distance = update.totalDistance;
        }
        this.emitTelemetry(telemetry);
      },
    );
    if (!subscribed) throw new Error('This device has no Cycling Power Measurement characteristic');

    this.controlPoint = undefined;
    this.hasControlPoint = false;
    this.crankLength = undefined;
    this.crankReading = false;
    const feature = await this.readOnce(server, SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerFeature);
    this.features = feature ? parseCyclingPowerFeature(feature) : undefined;
    await this.setUpControl(server);
    // Not awaited: a meter that never answers must still connect at once.
    if (this.crank && this.controlPoint) void this.readCrankLength(this.controlPoint);
  }

  /** Offered only to a meter that says its crank length can be read and set. */
  get crank(): PowerMeterCrank | undefined {
    return this.controlPoint && this.features?.crankLengthAdjustment ? this.crankApi : undefined;
  }

  /** Ask the meter for its crank length. Undefined if it will not say. */
  private async readCrankLength(point: CyclingPowerControlPoint): Promise<number | undefined> {
    this.crankReading = true;
    try {
      const response = await point.request(encodeRequestCrankLength(), this.crankTimeoutMs);
      const length = response ? crankLengthOf(response) : undefined;
      // An answer from an older link must not overwrite the new link's.
      if (point === this.controlPoint) this.crankLength = length;
      return length;
    } catch {
      return undefined;
    } finally {
      if (point === this.controlPoint) this.crankReading = false;
    }
  }

  /** Offered only to a meter that says it can zero and has somewhere to be
   *  told to, so the row never shows a Zero that can only fail. */
  get zero(): PowerMeterZero | undefined {
    const f = this.features;
    return this.controlPoint && (f?.offsetCompensation || f?.enhancedOffsetCompensation)
      ? this.zeroApi
      : undefined;
  }

  private async setUpControl(server: BluetoothRemoteGATTServer): Promise<void> {
    const characteristic = await this.getCharacteristic(
      server, SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerControlPoint,
    );
    if (!characteristic) return;
    this.hasControlPoint = true;
    const point = new CyclingPowerControlPoint({
      write: (bytes) => {
        bleLog.record({
          device: this.label, kind: 'write', uuid: CHARACTERISTIC.cyclingPowerControlPoint,
          bytes, note: cpsOpcodeName(bytes[0]),
        });
        return writeAcknowledged(characteristic, bytes);
      },
    });
    // Indications first: a meter refuses a control-point write until they
    // are on. A meter that will not indicate still reads power, so this must
    // not fail the connection; it just cannot be zeroed.
    try {
      await this.notifyOn(
        server, SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerControlPoint,
        (view) => point.onIndication(view),
        {
          kind: 'response',
          note: (view) => {
            const response = parseCpsResponse(view);
            return response && `${cpsOpcodeName(response.requestOpcode)}: ${response.text}`;
          },
        },
      );
    } catch (err) {
      console.warn(`${this.label}: control point indications refused`, err);
      return;
    }
    this.controlPoint = point;
  }
}

/** Cycling Speed and Cadence Service. Both event times tick at 1/1024 s here. */
export class BleSpeedCadenceSensor extends BleDevice {
  private cadence = new CrankCadenceTracker();
  private wheel = new WheelSpeedTracker(1024);
  reportsCadence = false;
  reportsWheel = false;

  constructor(bt: BluetoothDevice) {
    super(bt, bt.name ?? 'Speed / cadence sensor', ['cadence', 'speed']);
  }

  protected override async subscribe(server: BluetoothRemoteGATTServer): Promise<void> {
    this.cadence.reset();
    this.wheel.reset();
    const subscribed = await this.notifyOn(
      server, SERVICE.cyclingSpeedCadence, CHARACTERISTIC.cscMeasurement,
      (view) => {
        const data = parseCsc(view);
        const now = performance.now();
        const telemetry: { cadence?: number; speed?: number; distance?: number } = {};
        if (data.crank) {
          this.reportsCadence = true;
          const rpm = this.cadence.update(data.crank, now);
          if (rpm !== undefined) telemetry.cadence = rpm;
        }
        if (data.wheel) {
          this.reportsWheel = true;
          const update = this.wheel.update(data.wheel, settings.current.wheelCircumference, now);
          if (update.speed !== undefined) telemetry.speed = update.speed;
          telemetry.distance = update.totalDistance;
        }
        this.emitTelemetry(telemetry);
      },
    );
    if (!subscribed) throw new Error('This device has no CSC Measurement characteristic');
  }
}
