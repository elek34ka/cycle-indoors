import { setupDom } from './dom-setup';
const dom = setupDom();

const { check, report, suite } = await import('./harness');
const { settings, restoreSettings } = await import('../src/core/settings');
const { buildRiderData } = await import('../src/ui/rider-data');
const { buildSettingsView } = await import('../src/ui/settings-view');

const doc = dom.window.document;
const before = { ...settings.current };
const host = doc.querySelector<HTMLElement>('#profile-root')!;
buildRiderData(host);
buildSettingsView();
const field = (key: string) => host.querySelector<HTMLInputElement>(`input[data-setting="${key}"]`)!;
const enter = (key: string, value: string) => {
  field(key).value = value;
  field(key).dispatchEvent(new dom.window.Event('change'));
};

suite('the Profile tab', () => {
  const tabs = Array.from(doc.querySelectorAll<HTMLElement>('#tabs button')).map((b) => b.dataset.tab).join();
  check('sits between Library and Devices', tabs === 'ride,library,profile,devices,settings', tabs);
  check('a Library left on My rides opens on Workouts',
    restoreSettings({ librarySection: 'rides' } as unknown as Parameters<typeof restoreSettings>[0]).librarySection === 'workouts');
});

suite('rider data', () => {
  enter('ftp', '260');
  enter('riderWeight', '75');
  check('an edit is saved', settings.current.ftp === 260 && settings.current.riderWeight === 75);
  check('W/kg follows', host.querySelector('.rider-wkg')?.textContent === '3.47 W/kg', host.querySelector('.rider-wkg')?.textContent ?? '');
  enter('ftp', '20');
  check('out of range is refused and the old value shown', settings.current.ftp === 260 && field('ftp').value === '260');
  enter('ftp', '');
  check('so is an empty field', settings.current.ftp === 260 && field('ftp').value === '260');
  check('Settings no longer has these fields', ['ftp', 'hrMax', 'riderWeight', 'bikeWeight']
    .every((key) => !doc.querySelector(`#settings-form [data-setting="${key}"]`)) && !doc.querySelector('#settings-form .zone-editor'));
});

suite('Reset to defaults in Settings', () => {
  const zones = [0.55, 0.78, 0.90, 1.05, 1.20, 1.50];
  settings.patch({ smoothPowerSeconds: 10, powerZoneBounds: zones, hrMax: 190, bikeWeight: 9 });
  Array.from(doc.querySelectorAll<HTMLButtonElement>('#settings-form button')).find((b) => b.textContent === 'Reset to defaults')!.click();
  const s = settings.current;
  check('resets the app settings, and shows it', s.smoothPowerSeconds === 3
    && doc.querySelector<HTMLInputElement>('#settings-form [data-setting="smoothPowerSeconds"]')?.value === '3');
  check('and leaves the rider\'s data', s.ftp === 260 && s.riderWeight === 75 && s.hrMax === 190 && s.bikeWeight === 9
    && s.powerZoneBounds?.join() === zones.join());
});

settings.patch(before);
report();
