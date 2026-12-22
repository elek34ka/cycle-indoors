import type { RemoteHost } from '../remote/host';
import { el, qs, setText, toast } from './dom';

/** The link as a QR code. Always dark on white with its quiet zone, whatever
 *  the theme, or some phones will not read it. */
async function drawQr(host: HTMLElement, text: string): Promise<void> {
  // Loaded here, not at startup: most rides never open this.
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) if (qr.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  }
  const size = count + 8;
  host.innerHTML = `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code for your phone">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

const STATUS: Record<RemoteHost['status'], string> = {
  stopped: 'Not connected.',
  connecting: 'Connecting…',
  open: 'Waiting for your phone…',
  offline: 'No connection to the remote service. Trying again…',
  replaced: 'Another tab has taken over the remote. Close this and press Phone to take it back.',
  disconnected: 'Disconnected.',
};

/** Connects the ride to a phone and shows how to join it. */
export function openPhoneDialog(remote: RemoteHost): void {
  remote.start();
  const address = remote.address ?? '';

  const status = el('p', { attrs: { role: 'status' }, dataset: { role: 'phone-status' } });
  const show = () => setText(status, remote.phone ? 'Phone connected.' : STATUS[remote.status]);
  show();
  const stopWatching = remote.on('change', show);

  const overlay = el('div', { class: 'overlay confirm-overlay' });
  const close = () => {
    stopWatching();
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  };
  // Esc closes; no key reaches the ride behind (Space would start it).
  const onKey = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); close(); }
  };

  const code = el('div', { class: 'phone-qr' });
  drawQr(code, address).catch((err: unknown) => {
    console.warn('could not draw the QR code', err);
    code.textContent = 'The QR code could not be loaded. Use the link below.';
  });
  const link = el('input', { class: 'phone-link', type: 'text', value: address, attrs: { readonly: '', 'aria-label': 'Link for your phone' } });
  link.addEventListener('focus', () => link.select());
  const closeButton = el('button', { class: 'btn btn-primary', text: 'Close', on: { click: close } });

  overlay.append(el('div', { class: 'summary-card confirm-card' }, [
    el('h2', { text: 'Control the ride from your phone' }),
    el('p', { text: 'Scan this with the phone\'s camera. Both devices need internet. Anyone with the link can press these buttons until you disconnect.' }),
    code,
    link,
    status,
    el('div', { class: 'summary-actions' }, [
      el('button', {
        class: 'btn', text: 'Disconnect', dataset: { role: 'phone-disconnect' },
        on: { click: () => { remote.disconnect(); close(); } },
      }),
      el('button', {
        class: 'btn', text: 'Copy link',
        on: {
          click: () => {
            Promise.resolve(navigator.clipboard?.writeText(address) ?? Promise.reject(new Error('no clipboard')))
              .then(() => toast('Link copied.'), () => { link.focus(); toast('Copy the selected link.'); });
          },
        },
      }),
      closeButton,
    ]),
  ]));
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  qs('#app').append(overlay);
  closeButton.focus();
}
