// Runs on the extension's own pages: shows a "new version available" notice.
import { send } from './browser-api.js';

// Chromium browsers and Firefox get updates from the store instead.
const el = globalThis.__STORE__ ? null : document.getElementById('update');
if (el) {
  send({ type: 'checkUpdate' }).then((res) => {
    if (!res || !res.available) return;
    el.textContent = '';
    const link = document.createElement('a');
    link.href = res.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = `GPG for Gmail ${res.version} is available. Download it`;
    el.append(link);
    el.hidden = false;
  }).catch(() => {});
}
