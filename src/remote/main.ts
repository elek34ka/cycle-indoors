import './phone.css';
import { keepScreenAwake } from '../core/wake-lock';
import { REMOTE_URL } from './config';
import { PhoneRemote } from './phone';

new PhoneRemote(document.querySelector<HTMLElement>('#remote')!, { url: REMOTE_URL, code: location.hash.slice(1) });
keepScreenAwake(navigator, document);
// Scanning a new code while this page is open only changes the fragment.
window.addEventListener('hashchange', () => location.reload());
