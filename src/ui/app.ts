import type { RendererLoader } from '../scene/render/types';
import { hub } from '../devices/hub';
import { registerMockDevices, mock } from '../devices/setup';
import { applyRememberedUse, restorePairedDevices } from '../devices/ble/pair';
import { seedHistory, settings } from '../core/settings';
import { keepScreenAwake } from '../core/wake-lock';
import { startTheme } from '../core/theme';
import { session } from '../session/session';
import { CatalogClient } from '../catalog/client';
import { openLibraryStore, type LibraryStore } from '../library/db';
import { PersonalLibrary } from '../library/personal';
import { LibrarySource } from '../library/source';
import { dayOf } from '../profile/days';
import { REMOTE_URL } from '../remote/config';
import { RemoteHost } from '../remote/host';
import { DevicesView } from './devices-view';
import { LibraryView } from './library-view';
import { ProfileView } from './profile-view';
import { RideView } from './ride-view';
import { RouteSmootherView } from './route-smoother-view';
import { PowerCompareView } from './power-compare-view';
import { buildSettingsView } from './settings-view';
import { buildStravaPanel } from './strava-panel';
import { buildBackupPanel } from './backup-panel';
import { browserBackup, type Backup } from '../backup/backup';
import { showSummary } from './summary';
import { qs, toast } from './dom';

type TabName = 'ride' | 'library' | 'profile' | 'devices' | 'settings';

export interface BootOptions {
  /** the published catalog; tests pass one with a stand-in fetch */
  catalog?: CatalogClient;
  /** My library's storage; tests pass one over a stand-in IndexedDB */
  store?: Promise<LibraryStore>;
  /** the backup; tests pass one over a stand-in vault */
  backup?: (personal: PersonalLibrary) => Backup;
  /** the 3D view's renderer; tests pass a stand-in, since jsdom has no WebGL */
  sceneRenderer?: RendererLoader;
  /** the phone remote; tests pass one over a stand-in link */
  remote?: RemoteHost;
}

export function bootApp(options: BootOptions = {}): void {
  // before any view is built, so every canvas paints in the right theme from its first frame
  startTheme(document, settings, typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : undefined);
  const seeds = seedHistory(settings.current, dayOf(Date.now()));
  if (Object.keys(seeds).length > 0) settings.patch(seeds);
  // Opens in the background: nothing at boot waits for IndexedDB.
  const personal = new PersonalLibrary(options.store ?? openLibraryStore());
  const rideView = new RideView((snapshot) => showSummary(snapshot, personal), personal, options.remote ?? browserRemote());
  buildSettingsView();
  buildStravaPanel();
  buildBackupPanel(options.backup?.(personal) ?? browserBackup(personal, settings));
  new RouteSmootherView();
  new PowerCompareView();
  new DevicesView();
  keepScreenAwake(navigator, document);

  const tabs = qs('#tabs');
  const buttons = Array.from(tabs.querySelectorAll<HTMLButtonElement>('button'));
  const show = (name: TabName) => {
    for (const button of buttons) button.classList.toggle('active', button.dataset.tab === name);
    for (const view of Array.from(document.querySelectorAll('.view'))) {
      view.classList.toggle('active', view.id === `view-${name}`);
    }
    // the panel toggle only means something on the ride view
    qs('#toggle-sidebar').classList.toggle('hidden', name !== 'ride');
    // A hidden ride screen keeps riding but draws nothing: no graphs, no map frames.
    rideView.setActive(name === 'ride');
    if (name === 'library') library.open();
    if (name === 'profile') profile.open();
  };
  // The catalog is fetched when the Library or Profile opens, never here: boot must not
  // wait on the network.
  const source = new LibrarySource({
    loadBuiltin: (id) => rideView.loadBuiltin(id),
    loadFile: (file, origin, entry) => rideView.loadFromSource(file, origin, entry),
    showRide: () => show('ride'),
  }, options.catalog, personal);
  source.on('error', (message) => toast(message, 'error'));
  const library = new LibraryView(qs('#library-root'), source, () => show('ride'), options.sceneRenderer);
  const profile = new ProfileView(qs('#profile-root'), source);
  tabs.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest('button');
    if (button?.dataset.tab) show(button.dataset.tab as TabName);
  });
  qs('#browse-library').addEventListener('click', () => {
    library.setSection('workouts');
    show('library');
  });

  void bootDevices();

  session.on('state', (state) => {
    if (state === 'running') mock.rig.pedalling = true;
  });

  window.addEventListener('beforeunload', (e) => {
    if (session.snapshot.state === 'running' && session.snapshot.samples.length > 30) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

/** The phone remote, where its service is set up. It connects to nothing until
 *  the rider presses Phone. */
function browserRemote(): RemoteHost | undefined {
  if (!REMOTE_URL) return undefined;
  // Reached for only when used, inside RemoteHost's guards: where storage is
  // blocked, just naming sessionStorage throws, and would stop the app booting.
  const storage = {
    getItem: (key: string) => window.sessionStorage.getItem(key),
    setItem: (key: string, value: string) => window.sessionStorage.setItem(key, value),
    removeItem: (key: string) => window.sessionStorage.removeItem(key),
  };
  return new RemoteHost({ session, url: REMOTE_URL, page: window.location.href, storage });
}

/**
 * Bring up whatever the rider already paired. If real hardware is known, the
 * simulator stays off — two trainers both claiming the trainer role would mix
 * made-up numbers into a real ride. It is one click away in the devices panel.
 */
async function bootDevices(): Promise<void> {
  let restored: Awaited<ReturnType<typeof restorePairedDevices>> = [];
  try {
    restored = await restorePairedDevices();
  } catch (err) {
    console.warn('could not list paired Bluetooth devices', err);
  }

  for (const device of restored) {
    hub.register(device);
    applyRememberedUse(hub, device);
  }

  if (restored.length > 0) {
    if (!settings.current.autoConnectBle) return;
    for (const device of restored) {
      try {
        await device.connect();
      } catch {
        // Asleep, out of range, or radio off. Clear the intent so it does not
        // sit in a reconnect loop; the rider can press Connect when ready.
        await device.disconnect().catch(() => {});
      }
    }
    const connected = restored.filter((d) => d.status === 'connected');
    if (connected.length) toast(`Reconnected ${connected.map((d) => d.label).join(', ')}.`);
    return;
  }

  // The simulator is opt-in: off unless the rider asked for it in Settings.
  if (settings.current.useMockDevices) {
    registerMockDevices();
    try {
      await Promise.all([mock.trainer.connect(), mock.hrm.connect()]);
      mock.rig.pedalling = true;
    } catch (err) {
      toast(`Could not start the simulated devices: ${(err as Error).message}`, 'error');
    }
  }
}
