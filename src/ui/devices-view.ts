import { fileStamp, int } from '../core/format';
import { downloadBytes } from '../activity/fit-export';
import { settings } from '../core/settings';
import { hub } from '../devices/hub';
import { mock, registerMockDevices } from '../devices/setup';
import { FtmsTrainer } from '../devices/ble/ftms';
import { BlePowerMeter, BleHeartRateMonitor, BleSpeedCadenceSensor } from '../devices/ble/sensors';
import { BleDevice } from '../devices/ble/ble-device';
import { bleLog } from '../devices/ble/log';
import {
  applyRememberedUse, forgetDevice, isBluetoothAvailable, isBluetoothSupported, isCadenceOnly, pairDevice,
  requiresSecureContext, setCadenceOnly, type PairKind,
} from '../devices/ble/pair';
import type { Device } from '../devices/types';
import { session } from '../session/session';
import { describeSpinDown, isActive } from '../session/spin-down';
import { NOT_ZEROED_TODAY, ZERO_ADVICE, describeZero, isZeroing, zeroedToday } from '../session/power-zero';
import {
  CRANK_ADVICE, CRANK_MAX_MM, CRANK_MIN_MM, CRANK_RANGE_MESSAGE, describeCrankChange, describeCrankLength,
} from '../session/crank-length';
import { clear, el, qs, setClass, setText, toast } from './dom';

const ROLE_LABEL: Record<string, string> = {
  trainer: 'trainer control',
  power: 'power',
  cadence: 'cadence',
  speed: 'speed',
  heartRate: 'heart rate',
};

const STATUS_LABEL: Record<Device['status'], string> = {
  disconnected: 'not connected',
  connecting: 'connecting…',
  connected: 'connected',
  error: 'error',
};

const PAIR_BUTTONS: { kind: PairKind; label: string; title: string }[] = [
  { kind: 'trainer', label: 'Pair trainer', title: 'Smart trainers advertising the Fitness Machine Service (FTMS)' },
  { kind: 'heartRate', label: 'Pair HR strap', title: 'Any Bluetooth heart rate monitor' },
  { kind: 'power', label: 'Pair power meter', title: 'Cranks, pedals or hubs using the Cycling Power Service' },
  { kind: 'speedCadence', label: 'Pair speed / cadence', title: 'Cycling Speed and Cadence sensors' },
  { kind: 'any', label: 'Pair anything…', title: 'Show every nearby device, then work out what it offers' },
];

const LIVE_REFRESH_MS = 500;

const MOCK_IDS = ['mock-trainer', 'mock-hrm'];

interface Row {
  root: HTMLElement;
  sub: HTMLElement;
  live: HTMLElement;
  detail: HTMLElement;
  action: HTMLButtonElement;
  calibration: HTMLElement;
  calibrationText: HTMLElement;
  calibrationButton: HTMLButtonElement;
  /** the Cadence only checkbox, on a power meter's row */
  cadenceOnly: HTMLInputElement | null;
  /** zeroing, on a power meter's row */
  zero: { root: HTMLElement; text: HTMLElement; button: HTMLButtonElement } | null;
  /** the crank length line, on a power meter's row */
  crank: CrankLine | null;
}

/** A power meter's crank length line, and what the rider is doing with it. */
interface CrankLine {
  root: HTMLElement;
  text: HTMLElement;
  change: HTMLButtonElement;
  input: HTMLInputElement;
  save: HTMLButtonElement;
  cancel: HTMLButtonElement;
  editing: boolean;
  saving: boolean;
  /** the last change's outcome, shown until the next Change */
  result: string;
  failed: boolean;
}

/** A device that reports power and is not the trainer: what Cadence only is for. */
function isPowerMeter(device: Device): boolean {
  return device.roles.includes('power') && !device.roles.includes('trainer');
}

/** What pairing shows while it runs: the chooser is open, then the link is
 *  coming up. `null` once it is over, either way. */
type PairStage = 'Choosing…' | 'Connecting…' | null;

/** Device management lives on its own Devices tab. The top bar shows status,
 *  and a chip with nothing connected behind it opens the same chooser as the
 *  matching Pair button. */
export class DevicesView {
  private panel = qs('#devices-panel');
  private chips = qs('#device-chips');
  private list!: HTMLElement;
  private sources!: HTMLElement;
  private rows = new Map<string, Row>();
  private simButton!: HTMLButtonElement;
  private simMeterButton!: HTMLButtonElement;
  private lastChipRender = 0;
  /** A chip's pairing in progress, by its position in the top bar. */
  private chipStage: PairStage[] = [];

  constructor() {
    this.buildPanel();
    hub.on('devices', () => { this.syncRows(); this.renderChips(true); });
    hub.on('telemetry', () => this.renderChips(false));
    // Calibration steps should not wait for the next refresh to show.
    session.on('calibration', () => this.refreshLive());
    session.on('zeroing', () => this.refreshLive());
    session.on('state', () => this.refreshLive());
    window.setInterval(() => this.refreshLive(), LIVE_REFRESH_MS);
    this.syncRows();
    this.renderChips(true);
    void this.describeBluetooth();
  }

  // ---- top bar chips -------------------------------------------------------

  private renderChips(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastChipRender < 250) return;
    this.lastChipRender = now;

    const snapshot = hub.snapshot();
    const trainer = hub.trainer;
    const hr = hub.connected('heartRate')[0];

    const spec: { kind: PairKind; label: string; state: Device['status']; pairTitle: string }[] = [
      {
        kind: 'trainer',
        label: trainer?.status === 'connected' ? `${int(snapshot.power)} W` : 'No trainer',
        state: trainer?.status ?? 'disconnected',
        pairTitle: 'Pair a trainer',
      },
      {
        kind: 'heartRate',
        label: hr && snapshot.heartRate !== undefined ? `${int(snapshot.heartRate)} bpm` : 'No HR',
        state: hr?.status ?? 'disconnected',
        pairTitle: 'Pair a heart rate strap',
      },
    ];

    if (this.chips.children.length !== spec.length) {
      clear(this.chips);
      spec.forEach((s, i) => {
        this.chips.append(el('button', {
          class: 'chip',
          type: 'button',
          // Web Bluetooth only opens its chooser from a click, so pair straight from here.
          on: { click: () => void this.pair(s.kind, (stage) => { this.chipStage[i] = stage; this.renderChips(true); }) },
        }, [el('div', { class: 'dot' }), el('span')]));
      });
    }

    Array.from(this.chips.children).forEach((node, i) => {
      const s = spec[i];
      const stage = this.chipStage[i] ?? null;
      const pairable = stage === null && s.state !== 'connected' && s.state !== 'connecting';
      setText(node.lastElementChild!, stage ?? s.label);
      setClass(node, 'on', s.state === 'connected');
      setClass(node, 'pending', s.state === 'connecting' || stage !== null);
      setClass(node, 'err', s.state === 'error');
      (node as HTMLButtonElement).disabled = !pairable;
      (node as HTMLElement).title = pairable ? s.pairTitle : 'Manage devices on the Devices tab';
    });
  }

  // ---- panel ---------------------------------------------------------------

  private buildPanel(): void {
    clear(this.panel);
    this.list = el('div', { class: 'device-list' });
    this.sources = el('div', { class: 'source-summary' });

    const pairRow = el('div', { class: 'pair-row' });
    for (const button of PAIR_BUTTONS) {
      pairRow.append(el('button', {
        class: button.kind === 'trainer' ? 'btn btn-small btn-primary' : 'btn btn-small',
        text: button.label,
        title: button.title,
        on: {
          click: (e) => {
            const node = e.currentTarget as HTMLButtonElement;
            void this.pair(button.kind, (stage) => {
              node.disabled = stage !== null;
              node.textContent = stage ?? button.label;
            });
          },
        },
      }));
    }

    this.panel.append(
      el('h2', { text: 'Devices' }),
      el('p', { class: 'hint', id: 'ble-status', text: 'Checking Bluetooth…' }),
      pairRow,
      this.list,
      el('div', { class: 'phase-note' }, [
        el('strong', { text: 'Trainer control is live. ' }),
        document.createTextNode(
          'A trainer that reports a power target takes ERG watts from the workout; '
          + 'one that reports simulation support takes the gradient in free mode. '
          + 'Each row says whether this app currently holds control of the brake.',
        ),
      ]),
      this.sources,
      this.buildDiagnosticsSection(),
      this.buildSimulatorSection(),
    );
  }

  /** The Bluetooth log, for diagnosing a trainer from what it actually said.
   *  Shown, and recorded, only in debug mode. */
  private buildDiagnosticsSection(): HTMLElement {
    const section = el('div', { class: 'device-diagnostics' }, [
      el('p', {
        class: 'hint',
        text: 'While debug tools are on, every command sent to a trainer and everything it reports '
          + 'back is kept in memory. It stays on this computer unless you share the file.',
      }),
      el('div', { class: 'device-actions' }, [
        el('button', {
          class: 'btn btn-small',
          text: 'Download Bluetooth log',
          on: {
            click: () => downloadBytes(
              new TextEncoder().encode(bleLog.toText()),
              `cycle-indoors-ble-${fileStamp(new Date())}.txt`,
            ),
          },
        }),
      ]),
    ]);
    section.hidden = !settings.current.debugMode;
    settings.on('change', (s) => { section.hidden = !s.debugMode; });
    return section;
  }

  /** The simulated rider is a development aid, so it is folded away and off by
   *  default — it must never be mistaken for a real sensor. */
  private buildSimulatorSection(): HTMLElement {
    this.simButton = el('button', { class: 'btn btn-small' }) as HTMLButtonElement;
    this.simButton.addEventListener('click', () => void this.toggleSimulator());
    this.simMeterButton = el('button', { class: 'btn btn-small' }) as HTMLButtonElement;
    this.simMeterButton.addEventListener('click', () => void this.toggleSimulatedMeter());

    return el('details', { class: 'sim-disclosure' }, [
      el('summary', { text: 'Simulator' }),
      el('p', {
        class: 'hint',
        text: 'A simulated trainer and heart-rate strap, for trying the app out '
          + 'without hardware. Its numbers are invented — turn it off before a real ride. '
          + 'The simulated power meter reads a few percent below the trainer, for trying '
          + 'Cadence only and the power comparison; it is not kept after a reload.',
      }),
      el('div', { class: 'device-actions' }, [this.simButton, this.simMeterButton]),
    ]);
  }

  private simulatorActive(): boolean {
    return MOCK_IDS.some((id) => hub.find(id) !== undefined);
  }

  private async toggleSimulator(): Promise<void> {
    this.simButton.disabled = true;
    try {
      if (this.simulatorActive()) {
        for (const id of MOCK_IDS) await hub.unregister(id);
        settings.patch({ useMockDevices: false });
        toast('Simulated devices removed.');
      } else {
        registerMockDevices();
        settings.patch({ useMockDevices: true });
        await Promise.all([mock.trainer.connect(), mock.hrm.connect()]);
        mock.rig.pedalling = true;
        toast('Simulated trainer and strap connected.');
      }
    } catch (err) {
      toast(`Simulator: ${(err as Error).message}`, 'error');
    } finally {
      this.simButton.disabled = false;
      this.syncRows();
    }
  }

  /** The simulated meter rides on the same simulated rider, but is added on
   *  its own, so the trainer and strap stay exactly as they were. */
  private async toggleSimulatedMeter(): Promise<void> {
    this.simMeterButton.disabled = true;
    try {
      if (hub.find(mock.meter.id)) {
        await hub.unregister(mock.meter.id);
        toast('Simulated power meter removed.');
      } else {
        hub.register(mock.meter);
        await mock.meter.connect();
        toast('Simulated power meter connected.');
      }
    } catch (err) {
      toast(`Simulator: ${(err as Error).message}`, 'error');
    } finally {
      this.simMeterButton.disabled = false;
      this.syncRows();
    }
  }

  private async describeBluetooth(): Promise<void> {
    const node = qs('#ble-status');
    if (!isBluetoothSupported()) {
      setText(node, 'This browser has no Web Bluetooth. Use Chrome, Edge or another Chromium browser to pair real sensors.');
      node.classList.add('hint-warn');
      return;
    }
    if (requiresSecureContext()) {
      setText(node, 'Bluetooth needs a secure context. Open the app over https, or on localhost.');
      node.classList.add('hint-warn');
      return;
    }
    const available = await isBluetoothAvailable();
    setText(node, available
      ? 'Pair a sensor below — each opens your browser’s own device chooser. Where the browser supports listing granted devices, they reconnect on load; otherwise pick the sensor again from the chooser.'
      : 'Web Bluetooth is available but no radio was found — switch Bluetooth on, then pair below.');
    setClass(node, 'hint-warn', !available);
  }

  private async pair(kind: PairKind, show: (stage: PairStage) => void): Promise<void> {
    show('Choosing…');
    try {
      const { device: chosen } = await pairDevice(kind);
      const known = hub.find(chosen.id);
      if (known?.status === 'connected' || known?.status === 'connecting') {
        toast(`${known.label} is already paired.`);
        return;
      }
      // Picking a sensor that is paired but dropped reconnects it.
      const device = known ?? chosen;
      if (!known) {
        hub.register(device);
        applyRememberedUse(hub, device);
        this.syncRows();
      }
      show('Connecting…');
      await device.connect();
      this.retireMockFor(device);
      toast(`${device.label} connected.`);
    } catch (err) {
      const message = (err as Error).message;
      // Dismissing the chooser is a normal outcome, not a failure worth shouting about.
      if ((err as Error).name === 'NotFoundError' && /user|cancel/i.test(message)) return;
      toast(message, 'error');
    } finally {
      show(null);
      this.syncRows();
    }
  }

  /** A real trainer and the simulator both claim the trainer role; the real one wins. */
  private retireMockFor(device: Device): void {
    if (!device.roles.includes('trainer')) return;
    if (mock.trainer.status !== 'connected') return;
    void mock.trainer.disconnect();
    toast('Simulated trainer switched off — your real trainer is in charge now.');
  }

  private syncRows(): void {
    const devices = hub.list();
    for (const [id, row] of this.rows) {
      if (!devices.some((d) => d.id === id)) {
        row.root.remove();
        this.rows.delete(id);
      }
    }
    for (const device of devices) {
      if (!this.rows.has(device.id)) this.rows.set(device.id, this.buildRow(device));
    }
    if (devices.length === 0 && !this.list.querySelector('.empty')) {
      this.list.append(el('div', { class: 'empty', text: 'No devices yet — pair one above.' }));
    } else if (devices.length > 0) {
      this.list.querySelector('.empty')?.remove();
    }
    this.refreshLive();
  }

  private buildRow(device: Device): Row {
    const sub = el('div', { class: 'sub' });
    const live = el('div', { class: 'live' });
    const detail = el('div', { class: 'detail' });
    const action = el('button', { class: 'btn btn-small' }) as HTMLButtonElement;
    action.addEventListener('click', () => void this.toggleDevice(device, action));

    const buttons: HTMLElement[] = [action];
    if (device.transport === 'ble') {
      buttons.push(el('button', {
        class: 'btn btn-small btn-ghost',
        text: 'Forget',
        title: 'Remove this device from the app (browser permission stays until you revoke it in site settings)',
        on: {
          click: async () => {
            forgetDevice(device.id.replace(/^ble:/, ''));
            await hub.unregister(device.id);
            toast(`${device.label} removed.`);
          },
        },
      }));
    }

    // One button whose job follows the calibration: Calibrate, Cancel, Dismiss.
    const calibrationText = el('span', { class: 'calibration-text' });
    const calibrationButton = el('button', { class: 'btn btn-small' }) as HTMLButtonElement;
    calibrationButton.addEventListener('click', () => this.calibrationAction());
    const calibration = el('div', { class: 'calibration' }, [calibrationButton, calibrationText]);
    calibration.hidden = true;

    // Only a power meter can be told to supply cadence alone; set it before
    // a ride as easily as during one, so it is shown connected or not. Only a
    // Bluetooth meter's choice is remembered (setCadenceOnly ignores others).
    let use: HTMLElement | null = null;
    let cadenceOnly: HTMLInputElement | null = null;
    let zero: Row['zero'] = null;
    let crank: CrankLine | null = null;
    if (isPowerMeter(device)) {
      crank = this.buildCrankLine(device);
      // Built for every power meter; shown only while it can be zeroed.
      const text = el('span', { class: 'calibration-text' });
      const button = el('button', { class: 'btn btn-small' }) as HTMLButtonElement;
      button.addEventListener('click', () => this.zeroAction(device));
      const root = el('div', { class: 'calibration zero' }, [button, text]);
      root.hidden = true;
      zero = { root, text, button };
      const input = el('input', { type: 'checkbox' }) as HTMLInputElement;
      cadenceOnly = input;
      input.checked = isCadenceOnly(device.id);
      input.addEventListener('change', () => {
        setCadenceOnly(device.id, input.checked);
        hub.restrict(device.id, input.checked ? ['cadence'] : null);
        this.refreshLive();
      });
      use = el('label', {
        class: 'device-use',
        title: 'Take only cadence from this meter; power, speed and distance come from the trainer',
      }, [input, 'Cadence only']);
    }

    const root = el('div', { class: 'device-row' }, [
      el('div', {}, [
        el('div', { class: 'name', text: device.label }),
        sub,
        detail,
        live,
        use,
        zero?.root ?? null,
        crank?.root ?? null,
        calibration,
      ]),
      el('div', { class: 'device-row-actions' }, buttons),
    ]);
    this.list.append(root);
    return { root, sub, live, detail, action, calibration, calibrationText, calibrationButton, cadenceOnly, zero, crank };
  }

  /** Built for every power meter; shown only while it has a crank length. */
  private buildCrankLine(device: Device): CrankLine {
    const text = el('span', { class: 'calibration-text' });
    const change = el('button', { class: 'btn btn-small', text: 'Change' }) as HTMLButtonElement;
    const input = el('input', {
      type: 'number', step: '0.5', min: String(CRANK_MIN_MM), max: String(CRANK_MAX_MM),
      title: 'Crank length in millimetres',
    }) as HTMLInputElement;
    const save = el('button', { class: 'btn btn-small btn-primary', text: 'Save' }) as HTMLButtonElement;
    const cancel = el('button', { class: 'btn btn-small btn-ghost', text: 'Cancel' }) as HTMLButtonElement;
    const root = el('div', { class: 'calibration crank' }, [change, input, save, cancel, text]);
    root.hidden = true;
    const line: CrankLine = {
      root, text, change, input, save, cancel, editing: false, saving: false, result: '', failed: false,
    };

    change.addEventListener('click', () => {
      const current = device.crank?.lengthMm;
      input.value = current === undefined ? '' : String(current);
      Object.assign(line, { editing: true, result: '', failed: false });
      this.refreshLive();
      input.focus();
    });
    cancel.addEventListener('click', () => {
      Object.assign(line, { editing: false, result: '', failed: false });
      this.refreshLive();
    });
    const submit = () => void this.saveCrankLength(device, line);
    save.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
      if (event.key === 'Escape') cancel.click();
    });
    return line;
  }

  private async saveCrankLength(device: Device, line: CrankLine): Promise<void> {
    if (line.saving) return;
    line.saving = true;
    this.refreshLive();
    try {
      const { sent, reported } = await session.changeCrankLength(device.id, line.input.value);
      const note = describeCrankChange(sent, reported);
      Object.assign(line, { editing: false, result: note, failed: note !== '' });
    } catch (err) {
      const reason = (err as Error).message;
      // A bad entry keeps the field open to correct; anything else ends the edit.
      if (reason === CRANK_RANGE_MESSAGE) Object.assign(line, { result: reason, failed: true });
      else Object.assign(line, { editing: false, result: `Change failed: ${reason}`, failed: true });
    } finally {
      line.saving = false;
      this.refreshLive();
    }
  }

  /** A connected meter that says its crank length can be read and set. */
  private renderCrank(device: Device, row: Row): void {
    const line = row.crank;
    if (!line) return;
    const crank = device.crank;
    const offered = device.status === 'connected' && crank !== undefined;
    line.root.hidden = !offered;
    if (!offered || !crank) {
      Object.assign(line, { editing: false, result: '', failed: false });
      return;
    }
    const refused = session.whyNoCrankChange;
    // A ride started mid-edit: drop the edit rather than offer a Save that fails.
    if (refused && line.editing && !line.saving) line.editing = false;

    line.change.hidden = line.editing;
    line.input.hidden = !line.editing;
    line.save.hidden = !line.editing;
    line.cancel.hidden = !line.editing;
    line.change.disabled = refused !== undefined;
    line.change.title = refused ?? CRANK_ADVICE;
    line.input.disabled = line.saving;
    line.save.disabled = line.saving;
    setText(line.save, line.saving ? 'Saving…' : 'Save');

    const parts = [describeCrankLength(crank)];
    if (line.result) parts.push(line.result);
    else if (refused) parts.push(refused);
    setText(line.text, parts.join(' · '));
    setClass(line.root, 'calibration-error', line.failed);
  }

  private zeroAction(device: Device): void {
    const state = session.zeroing;
    if (state.phase !== 'idle' && !isZeroing(state) && state.deviceId === device.id) session.dismissZero();
    else session.zero(device.id).catch((err) => toast((err as Error).message, 'error'));
  }

  /** A connected power meter that says it can zero, and any meter whose zero
   *  result is still on screen. One zero at a time across all meters. */
  private renderZero(device: Device, row: Row): void {
    const zero = row.zero;
    if (!zero) return;
    const state = session.zeroing;
    const mine = state.phase !== 'idle' && state.deviceId === device.id;
    const offered = device.status === 'connected' && device.zero !== undefined;
    zero.root.hidden = !offered && !mine;
    if (zero.root.hidden) return;

    setClass(zero.root, 'calibration-ok', mine && state.phase === 'succeeded');
    setClass(zero.root, 'calibration-error', mine && state.phase === 'failed');
    if (mine) {
      const running = isZeroing(state);
      setText(zero.button, running ? 'Zeroing…' : 'Dismiss');
      zero.button.disabled = running;
      zero.button.title = '';
      setText(zero.text, describeZero(state));
      return;
    }
    const refused = session.whyNoZero;
    setText(zero.button, 'Zero');
    zero.button.disabled = refused !== undefined;
    zero.button.title = refused ?? ZERO_ADVICE;
    const today = zeroedToday(session.lastZeroOf(device.id), new Date());
    setText(zero.text, refused ?? (today ? '' : NOT_ZEROED_TODAY));
  }

  private calibrationAction(): void {
    const phase = session.calibration.phase;
    if (isActive(session.calibration)) session.cancelCalibration();
    else if (phase === 'succeeded' || phase === 'failed') session.dismissCalibration();
    else session.calibrate().catch((err) => toast((err as Error).message, 'error'));
  }

  /** Only the trainer in charge, only while connected, and only if it says it
   *  can spin down — the simulated trainer never does. */
  private renderCalibration(device: Device, row: Row, speed: number | undefined): void {
    const offered = device === hub.trainer && device.status === 'connected'
      && device.control?.spinDown !== undefined;
    row.calibration.hidden = !offered;
    if (!offered) return;

    const state = session.calibration;
    const phase = state.phase;
    setClass(row.calibration, 'calibration-ok', phase === 'succeeded');
    setClass(row.calibration, 'calibration-error', phase === 'failed');

    if (phase === 'idle') {
      const refused = session.whyNoCalibration;
      setText(row.calibrationButton, 'Calibrate');
      row.calibrationButton.disabled = refused !== undefined;
      row.calibrationButton.title = refused
        ?? 'Spin-down calibration: speed up, then coast while the trainer measures itself';
      setText(row.calibrationText, refused ?? '');
      return;
    }
    row.calibrationButton.disabled = false;
    row.calibrationButton.title = '';
    setText(row.calibrationButton, isActive(state) ? 'Cancel' : 'Dismiss');
    setText(row.calibrationText, describeSpinDown(state, speed));
  }

  private async toggleDevice(device: Device, button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    try {
      if (device.status === 'connected') await device.disconnect();
      else {
        await device.connect();
        this.retireMockFor(device);
      }
    } catch (err) {
      toast(`${device.label}: ${(err as Error).message}`, 'error');
    } finally {
      button.disabled = false;
      this.refreshLive();
    }
  }

  /** Status, battery and live numbers, without rebuilding the rows. */
  private refreshLive(): void {
    const snapshot = hub.snapshot();
    for (const device of hub.list()) {
      const row = this.rows.get(device.id);
      if (!row) continue;

      const limited = hub.restrictionOf(device.id);
      const powerUnused = limited !== undefined && !limited.has('power');
      // The hub is the truth: the row can be built before the remembered
      // choice is applied.
      if (row.cadenceOnly) row.cadenceOnly.checked = powerUnused;
      const bits = [STATUS_LABEL[device.status], powerUnused
        ? 'cadence only · power not used'
        : device.roles.map((r) => ROLE_LABEL[r] ?? r).join(', ')];
      if (device.battery !== undefined) bits.push(`battery ${device.battery}%`);
      setText(row.sub, bits.join(' · '));
      // A failed pairing should leave its reason on screen, not only in a toast.
      const failure = device instanceof BleDevice && device.status !== 'connected' ? device.lastError : undefined;
      setText(row.detail, failure ? `${describe(device)}${describe(device) ? ' · ' : ''}${failure}` : describe(device));
      setClass(row.detail, 'detail-error', Boolean(failure));
      setClass(row.root, 'is-connected', device.status === 'connected');
      setClass(row.root, 'is-error', device.status === 'error');

      const live = device.status === 'connected'
        ? [
            hub.sourceOf('power') === device ? `${int(snapshot.power)} W` : null,
            hub.sourceOf('cadence') === device ? `${int(snapshot.cadence)} rpm` : null,
            hub.sourceOf('speed') === device ? `${int(snapshot.speed)} km/h` : null,
            hub.sourceOf('heartRate') === device ? `${int(snapshot.heartRate)} bpm` : null,
          ].filter(Boolean).join('  ·  ')
        : '';
      setText(row.live, live);

      setText(row.action, device.status === 'connected' ? 'Disconnect' : device.status === 'connecting' ? '…' : 'Connect');
      setClass(row.action, 'btn-primary', device.status !== 'connected' && device.status !== 'connecting');
      row.action.disabled = device.status === 'connecting';
      this.renderCalibration(device, row, snapshot.speed);
      this.renderZero(device, row);
      this.renderCrank(device, row);
    }

    setText(this.simButton, this.simulatorActive()
      ? 'Remove simulated trainer + strap'
      : 'Add simulated trainer + strap');
    setText(this.simMeterButton, hub.find(mock.meter.id)
      ? 'Remove simulated power meter'
      : 'Add simulated power meter');

    clear(this.sources);
    const metrics = [
      ['Power', hub.sourceOf('power')],
      ['Heart rate', hub.sourceOf('heartRate')],
      ['Cadence', hub.sourceOf('cadence')],
      ['Speed', hub.sourceOf('speed')],
    ] as const;
    if (metrics.some(([, device]) => device)) {
      this.sources.append(el('div', { class: 'panel-head', text: 'Reading from' }));
      for (const [label, device] of metrics) {
        this.sources.append(el('div', { class: 'row' }, [
          el('span', { text: label }),
          el('strong', { text: device?.label ?? '—' }),
        ]));
      }
    }
  }
}

/** The per-device extra line: what a trainer can be told to do, where a strap sits. */
function describe(device: Device): string {
  if (device instanceof FtmsTrainer) {
    const parts = [device.describeControl()];
    if (device.powerRange) parts.push(`${device.powerRange.min}–${device.powerRange.max} W`);
    if (device.status === 'connected') parts.push(device.describeControlState());
    const last = device.lastControlResult;
    if (last) parts.push(last);
    if (device.lastMachineStatus) parts.push(device.lastMachineStatus);
    return parts.join(' · ');
  }
  if (device instanceof BleHeartRateMonitor) {
    const parts: string[] = [];
    if (device.location) parts.push(`worn on the ${device.location}`);
    if (device.contactDetected === false) parts.push('no skin contact');
    return parts.join(' · ');
  }
  if (device instanceof BlePowerMeter || device instanceof BleSpeedCadenceSensor) {
    const parts: string[] = [];
    if (device instanceof BlePowerMeter && device.zero) parts.push('zero offset supported');
    if (device.reportsCadence) parts.push('reports crank revolutions');
    if (device.reportsWheel) parts.push(`wheel ${settings.current.wheelCircumference} mm`);
    return parts.join(' · ');
  }
  if (device instanceof BleDevice) {
    return [device.identity.manufacturer, device.identity.model].filter(Boolean).join(' ');
  }
  return '';
}
