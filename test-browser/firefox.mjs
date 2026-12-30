// Runs build/firefox in a hidden Firefox with a throwaway profile, against a
// mock www.icloud.com, mail.google.com, Outlook and mail.yahoo.com. The real pages may be laid out
// differently. Every request goes to a local server, so nothing reaches the
// internet.
//   npm run firefox && npm run test:firefox
//   npm run firefox:compose && COMPOSE=1 npm run test:firefox
//   npm run firefox:preview && PREVIEW=1 npm run test:firefox   (creating and backing up a key)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as openpgp from 'openpgp';
import { keyFlow } from './keys.mjs';
import { CSP, EVIL, HOST_ID, PASS, bob, corsFor, me, pageFor, redirectFor, sealed } from './pages.mjs';
import { signatureChecks } from './signatures.mjs';
import { OUTLOOK_HOSTS } from '../src/outlook-hosts.js';

const PREVIEW = process.env.PREVIEW === '1';
// Previews have the compose button too.
const COMPOSE = PREVIEW || process.env.COMPOSE === '1';
const FIREFOX = process.env.FIREFOX || '/Applications/Firefox.app/Contents/MacOS/firefox';
const SIGNATURES = process.env.SIGNATURES === '1';
const offByDefault = ',outlook:false,microsoft365:false,yahoo:false';
const ADDON_ID = COMPOSE || SIGNATURES
  ? 'gpg-for-gmail-test@jaxonashton.github.io' : 'gpg-for-gmail@jaxonashton.github.io';
const dir = mkdtempSync(join(tmpdir(), 'gpgmail-firefox-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// ---- Mock sites ----
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=mock', '-addext', 'subjectAltName=DNS:www.icloud.com,DNS:www-mail.icloud-sandbox.com,DNS:mail.google.com,DNS:mail-attachment.googleusercontent.com,DNS:outlook.live.com,DNS:outlook.office.com,DNS:outlook.office365.com,DNS:outlook.cloud.microsoft,DNS:mail.yahoo.com', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
const site = https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (req, res) => {
  const known = ['www.icloud.com', 'www-mail.icloud-sandbox.com', 'mail.google.com', 'mail-attachment.googleusercontent.com', ...OUTLOOK_HOSTS, 'mail.yahoo.com'].includes(req.headers.host);
  const { pathname } = new URL(req.url, 'https://mock');
  if (known && redirectFor(pathname)) { res.writeHead(302, { location: redirectFor(pathname) }); res.end(); return; }
  res.writeHead(known ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, ...corsFor(req.headers.host, req.headers.origin) });
  res.end(known ? pageFor(pathname) : '');
});
const sitePort = await listen(site);
const proxy = http.createServer((req, res) => { res.writeHead(404); res.end(); });
proxy.on('connect', (req, socket) => {
  const upstream = net.connect(sitePort, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); upstream.pipe(socket).pipe(upstream); });
  upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
});
const proxyPort = await listen(proxy);

// ---- Firefox, driven over Marionette ----
const spare = net.createServer(); const marionettePort = await listen(spare); await new Promise((r) => spare.close(r));
const profile = join(dir, 'profile');
const downloads = join(dir, 'downloads');
mkdirSync(profile); mkdirSync(downloads);
writeFileSync(join(profile, 'user.js'), Object.entries({
  'marionette.port': marionettePort,
  'security.notification_enable_delay': 0,
  'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': proxyPort,
  'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': proxyPort,
  'browser.download.folderList': 2, 'browser.download.dir': downloads,
  'browser.shell.checkDefaultBrowser': false, 'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false, 'app.update.disabledForTesting': true,
}).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
const firefox = spawn(FIREFOX, ['--headless', '--no-remote', '--marionette', '--profile', profile], {
  stdio: 'ignore',
  env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, // lets the test see the closed shadow root
});
const exited = new Promise((r) => firefox.once('exit', r));
const timeout = setTimeout(() => { console.log('FAIL overall timeout'); firefox.kill('SIGKILL'); process.exit(1); }, 90000);

let socket;
for (let i = 0; !socket; i++) {
  socket = await new Promise((r) => { const s = net.connect(marionettePort, '127.0.0.1'); s.once('connect', () => r(s)); s.once('error', () => r(null)); });
  if (!socket) { if (i > 150) throw new Error('Firefox did not start'); await sleep(150); }
}
let data = Buffer.alloc(0); let id = 0; const waiting = new Map();
socket.on('data', (chunk) => {
  data = Buffer.concat([data, chunk]);
  for (;;) {
    const colon = data.indexOf(':');
    if (colon < 0) return;
    const end = colon + 1 + Number(data.subarray(0, colon));
    if (data.length < end) return;
    const m = JSON.parse(data.subarray(colon + 1, end)); data = data.subarray(end);
    if (!Array.isArray(m)) continue; // the greeting
    const [ok, fail, name] = waiting.get(m[1]); waiting.delete(m[1]);
    if (m[2]) fail(new Error(`${name}: ${m[2].error} ${m[2].message}`)); else ok(m[3]);
  }
});
const cmd = (name, params = {}) => new Promise((ok, fail) => {
  waiting.set(++id, [ok, fail, name]);
  const body = Buffer.from(JSON.stringify([0, id, name, params]));
  socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
});
// The system sandbox may look inside the extension's closed shadow root.
const run = async (fn, ...args) => (await cmd('WebDriver:ExecuteScript', { script: `return (${fn}).apply(null, arguments)`, args, sandbox: 'system' })).value;
const inBrowser = async (fn, ...args) => {
  await cmd('Marionette:SetContext', { value: 'chrome' });
  try { return await run(fn, ...args); } finally { await cmd('Marionette:SetContext', { value: 'content' }); }
};
const go = (url) => cmd('WebDriver:Navigate', { url });
const until = async (name, f) => {
  for (let i = 0; i < 40; i++) { const v = await f().catch(() => null); if (v) return v; await sleep(150); }
  throw new Error(`timed out: ${name}`);
};
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : detail); };

const ui = (fn, ...args) => run(`function (id, ...rest) { const h = document.getElementById(id); return h ? (${fn}).apply(h.openOrClosedShadowRoot, rest) : null; }`, HOST_ID, ...args);
const button = () => ui(function () { const b = this.querySelector('.fab.decrypt'); const r = b.getBoundingClientRect(); return { shown: !b.hidden, corner: [innerWidth - r.right, innerHeight - r.bottom].map(Math.round).join() }; });
const click = (text) => ui(function (t) { [...this.querySelectorAll('button')].filter((b) => b.textContent.includes(t) && !b.hidden).pop()?.click(); }, text);
const dialog = async () => (await ui(function () { return this.querySelector('.dialog')?.textContent || ''; })) || '';
const type = (text) => ui(function (t) { this.querySelector('input[type=password]').value = t; }, text);
const inFrame = async (path, fn, ...args) => {
  await cmd('WebDriver:SwitchToFrame', { id: null });
  try { for (const i of path) await cmd('WebDriver:SwitchToFrame', { id: i }); return await run(fn, ...args); } finally { await cmd('WebDriver:SwitchToFrame', { id: null }); }
};
const text = (path = []) => inFrame(path, () => document.body.innerText);
const has = (path, words) => until(words, async () => (await text(path)).includes(words));

run: try {
  await cmd('WebDriver:NewSession', { acceptInsecureCerts: true });
  await cmd('Addon:Install', { path: resolve(`build/firefox${PREVIEW ? '-preview' : COMPOSE ? '-compose' : SIGNATURES ? '-signatures' : ''}`), temporary: true });
  const info = await inBrowser((addon) => {
    const p = WebExtensionPolicy.getByID(addon);
    return { host: p.mozExtensionHostname };
  }, ADDON_ID);
  const sites = () => inBrowser((addon) => {
    const p = WebExtensionPolicy.getByID(addon);
    return ['mail.google.com', 'www.icloud.com', 'www-mail.icloud-sandbox.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft', 'mail.yahoo.com'].filter((h) => p.canAccessURI(Services.io.newURI(`https://${h}/`))).join();
  }, ADDON_ID);
  check('installs with access to Gmail only', (await sites()) === 'mail.google.com', await sites());

  await go(`moz-extension://${info.host}/options.html`);
  if (process.env.PREVIEW === '1') {
    const element = async (selector) => Object.values((await cmd('WebDriver:FindElement', { using: 'css selector', value: selector })).value)[0];
    await keyFlow({
      run,
      answer: (accept) => until('confirm box', async () => { await cmd(accept ? 'WebDriver:AcceptAlert' : 'WebDriver:DismissAlert'); return true; }),
      setFile: async (selector, path) => cmd('WebDriver:ElementSendKeys', { id: await element(selector), text: path }),
    }, { downloads, until, check });
  } else {
  await has([], 'No key saved');
  await run((key) => { document.getElementById('key').value = key; document.querySelector('#form button').click(); }, me.privateKey);
  check('settings page saves a key', await has([], 'me@example.com'));

  if (SIGNATURES) {
    await signatureChecks({
      check, until,
      addKey: async (key) => {
        await run((k) => { document.getElementById('pubstatus').textContent = ''; document.getElementById('pubkey').value = k; document.querySelector('#pubform button').click(); }, key);
        return until('public key', () => run(() => document.getElementById('pubform').offsetParent !== null && document.getElementById('pubstatus').textContent));
      },
      visit: async (url) => { await go(url); await until('button', async () => (await button())?.shown); },
      click, dialog, typePassphrase: type,
      boxes: () => run(() => [...document.querySelectorAll('[data-gpgmail-decrypted]')].map((b) => `${b.firstChild.textContent} ${b.style.borderLeftColor}`)),
    });
    break run;
  }

  const ticked = () => run(() => [...document.querySelectorAll('#services input')].map((b) => `${b.name}:${b.checked}`).join());
  const tick = async (name) => {
    const { value } = await cmd('WebDriver:FindElement', { using: 'css selector', value: `#services input[name=${name}]` });
    await cmd('WebDriver:ElementClick', { id: Object.values(value)[0] });
  };
  const answer = (which) => until('permission prompt', () => inBrowser((w) => {
    const prompt = window.PopupNotifications.panel.querySelector('popupnotification');
    if (window.PopupNotifications.panel.state !== 'open' || !prompt) return false;
    prompt[w].click();
    return true;
  }, which));
  check('Gmail starts on and iCloud Mail off', (await until('services', ticked)) === `gmail:true,icloud:false${offByDefault}`, await ticked());
  // The welcome page opened in front, and prompts wait for their own tab.
  const { value: handle } = await cmd('WebDriver:GetWindowHandle');
  await cmd('WebDriver:SwitchToWindow', { handle, focus: true });
  await tick('icloud'); await answer('secondaryButton');
  check('refusing access leaves iCloud Mail off', await has([], "access wasn't allowed") && (await ticked()) === `gmail:true,icloud:false${offByDefault}`, await ticked());
  await tick('icloud'); await answer('button');
  check('allowing access turns it on beside Gmail', await has([], 'iCloud Mail is on') && (await ticked()) === `gmail:true,icloud:true${offByDefault}`, await ticked());
  check('access now covers iCloud and its email frames', (await sites()).split(',').length === 3, await sites());

  await go('https://www.icloud.com/mail/real');
  await until('button', async () => (await button())?.shown);
  const { corner } = await button();
  check('button is in the lower right corner', corner === '24,24', corner);
  await has([0, 0], 'Hi there');
  await has([0, 1], 'Hi there');
  check('no second button in the email frames', (await inFrame([0, 0], (h) => !document.getElementById(h), HOST_ID)));
  await sleep(500); // let the frames' scripts start
  await click('Decrypt');
  await until('passphrase', async () => (await dialog()).includes('Passphrase needed'));
  await type('nope'); await click('Unlock');
  check('wrong passphrase is rejected', await until('wrong', async () => (await dialog()).includes('Wrong passphrase')));
  await type(PASS); await click('Unlock');
  check('decrypts both emails of a conversation, asking once', await has([0, 0], 'Secret one') && await has([0, 1], 'Secret one'));
  const shown = await text([0, 0]);
  check('keeps the rest, and HTML stays text', shown.includes('Hi there') && shown.includes('Regards') && shown.includes('<script>'), shown);
  await click('Decrypt');
  check('says so when nothing is left to decrypt', await until('nothing', async () => (await dialog()).includes('Nothing to decrypt')));

  await go('https://www.icloud.com/mail/real-folded');
  await has([0], ''); await until('folded button', async () => (await button())?.shown); await sleep(500);
  await click('Decrypt');
  check('explains See More when the message is folded away', await until('see more', async () => (await dialog()).includes('See More')));
  await click('Cancel');
  await inFrame([0], () => { document.querySelector('.fold').classList.remove('fold'); });
  await click('Decrypt');
  check('decrypts after unfolding, key still unlocked', await has([0], 'Secret one'));

  await go('https://www.icloud.com/photos/');
  await until('photos', async () => (await button()) !== null);
  check('no button in other iCloud apps', !(await button()).shown);

  await go('https://mail.google.com/direct');
  await until('gmail', async () => (await button())?.shown);
  check('Gmail has the button in the same place', (await button()).corner === corner, (await button()).corner);
  await click('Decrypt');
  check('Gmail decrypts with the same key', await has([], 'Secret one'));

  const editor = () => run(() => document.querySelector('[role=textbox]').innerHTML);
  await go('https://mail.google.com/drafting');
  await until('drafting button', async () => (await button())?.shown);
  const written = await editor();
  await click('Decrypt');
  await until('drafting result', async () => (await dialog()).includes('Nothing to decrypt') || (await text()).includes('Secret one'));
  check('Decrypt leaves a draft alone', (await editor()) === written && (await dialog()).includes('Nothing to decrypt'));
  await go('https://mail.google.com/replying');
  await until('replying button', async () => (await button())?.shown);
  const quoted = await editor();
  await click('Decrypt');
  await has([], 'Secret one');
  check('decrypts the received email, not the quote in the reply', (await editor()) === quoted
    && (await run(() => document.querySelector('#received').innerText)).includes('Secret one'));

  await go('https://mail.google.com/mime');
  await until('mime button', async () => (await button())?.shown);
  await click('Decrypt');
  const opened = async () => { const t = await dialog(); return t.includes('Hidden subject') && t; };
  const shownEmail = await until('mime email', opened);
  check('Gmail: opens a PGP/MIME email in one click', shownEmail.includes('Sealed text') && shownEmail.includes('page.html'), shownEmail);
  check('says the From line proves nothing', shownEmail.includes('prove who sent it'), shownEmail);

  // Gmail opens links itself, in a tab. This page tries the same with Save.
  await run(() => { document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a) { e.preventDefault(); document.body.dataset.caught = a.href; } }, true); });
  const tabs = async () => (await cmd('WebDriver:GetWindowHandles')).length;
  const before = await tabs();
  await click('Save');
  const saved = await until('download', async () => readdirSync(downloads).includes('page.html') && readFileSync(join(downloads, 'page.html'), 'utf8')).catch(() => '');
  check('Save downloads the file as it was', saved === EVIL, saved);
  check('the page cannot catch Save, and no tab opens', !(await run(() => document.body.dataset.caught)) && (await tabs()) === before);

  await go('https://mail.google.com/mime-elsewhere');
  await until('elsewhere button', async () => (await button())?.shown);
  await click('Decrypt');
  const elsewhere = await until('elsewhere', async () => { const t = await dialog(); return /Hidden subject|Could not fetch/.test(t) && t; });
  check('Gmail: follows a download to another Google address', elsewhere.includes('Sealed text'), elsewhere);

  await go('https://mail.google.com/mime-links');
  await until('links button', async () => (await button())?.shown);
  await click('Decrypt');
  const linked = await until('linked', async () => { const t = await dialog(); return /Hidden subject|Could not|Nothing/.test(t) && t; });
  check('Gmail: finds the attachment by its link', linked.includes('Sealed text'), linked);
  await click('Close');
  await sleep(300);
  check('and opens it only once', (await dialog()) === '', await dialog());

  await go('https://www.icloud.com/mail/real-mime');
  await until('icloud mime button', async () => (await button())?.shown);
  await has([0, 0], 'encrypted.asc');
  await sleep(500);
  await click('Decrypt');
  check('iCloud: spots encrypted.asc and says what to do', await until('steps', async () => (await dialog()).includes('Click encrypted.asc in the email')));
  await click('Choose file');
  await until('file box', () => ui(function () { return Boolean(this.querySelector('input[type=file]')); }));
  await ui(function (body) {
    const input = this.querySelector('input[type=file]');
    input.mozSetFileArray([new input.ownerDocument.defaultView.File([body], 'encrypted (1).asc')]);
    this.querySelector('.dialog .primary').click();
  }, sealed);
  check('iCloud: opens the chosen file', (await until('chosen email', opened)).includes('Sealed text'));

  {
    await go(`moz-extension://${info.host}/options.html`);
    await until('services', ticked);
    await tick('outlook'); await answer('button');
    check('Outlook.com can be turned on', await has([], 'Outlook.com / Hotmail / Live is on'));
    await go('https://outlook.live.com/mail/outlook');
    await until('outlook button', async () => (await button())?.shown);
    await click('Decrypt');
    check('Outlook.com decrypts in place', await has([], 'Secret one') && (await text()).includes('Regards'));
    await go(`moz-extension://${info.host}/options.html`);
    await until('services', ticked);
    await tick('microsoft365'); await answer('button');
    check('Microsoft 365 can be turned on', await has([], 'Microsoft 365 is on'));
    for (const host of OUTLOOK_HOSTS.slice(1)) {
      await go(`https://${host}/mail/outlook`);
      check(`Decrypt button on ${host}`, await until(host, async () => (await button())?.shown));
    }
    await go(`moz-extension://${info.host}/options.html`);
    await until('services', ticked);
    await tick('outlook');
    check('turning Outlook.com off gives back only its access', await has([], 'Outlook.com / Hotmail / Live is off') && !(await sites()).includes('outlook.live.com') && (await sites()).includes('outlook.office.com'), await sites());
    await tick('microsoft365');
    check('turning Microsoft 365 off gives its access back', await has([], 'Microsoft 365 is off') && !(await sites()).includes('outlook'), await sites());
  }

  {
    await go(`moz-extension://${info.host}/options.html`);
    await until('services', ticked);
    await tick('yahoo'); await answer('button');
    check('Yahoo Mail can be turned on', await has([], 'Yahoo Mail is on'));
    await go('https://mail.yahoo.com/d/folders/1');
    await until('yahoo button', async () => (await button())?.shown);
    await click('Decrypt');
    check('Yahoo Mail decrypts in place', await has([], 'Secret one') && (await text()).includes('Regards'));
    await go(`moz-extension://${info.host}/options.html`);
    await until('services', ticked);
    await tick('yahoo');
    check('turning Yahoo Mail off gives its access back', await has([], 'Yahoo Mail is off') && !(await sites()).includes('yahoo'), await sites());
  }

  const drafts = () => run(() => document.querySelectorAll('[data-gpgmail-compose]').length);
  const pressDraft = (i) => run((n) => { document.querySelectorAll('[data-gpgmail-compose]')[n].openOrClosedShadowRoot.querySelector('button').click(); }, i);
  const draft = (id) => run((d) => document.querySelector(`#${d} [role=textbox]`).innerText, id);
  const to = () => ui(function () { return this.querySelector('.dialog input[type=text]').value; });
  if (!COMPOSE) {
    await go('https://mail.google.com/compose');
    await until('compose page', async () => (await button())?.shown);
    await sleep(1200);
    check('a normal build adds nothing to drafts', (await drafts()) === 0);
  } else {
    await go(`moz-extension://${info.host}/options.html`);
    await has([], 'me@example.com');
    await run((key) => { document.getElementById('pubkey').value = key; document.querySelector('#pubform button').click(); }, bob.publicKey);
    check('settings save a public key', await has([], 'bob@example.com'));
    await go('https://mail.google.com/compose');
    await until('draft buttons', async () => (await drafts()) === 2);
    await pressDraft(1);
    await until('second dialog', async () => (await dialog()).includes('Recipients'));
    check('an empty To field stays empty, not filled from the inbox', (await to()) === '', await to());
    check('warns about an attached file', (await dialog()).includes('Attached files are sent as they are'));
    await click('Cancel');
    await pressDraft(0);
    await until('first dialog', async () => (await dialog()).includes('Recipients'));
    check('recipients come from that draft only', (await to()) === 'bob@example.com', await to());
    await click('Apply');
    // The key may still be unlocked from reading mail above.
    const asked = await until('passphrase or result', async () => ((await dialog()).includes('Passphrase needed') ? 'ask' : (await draft('one')).includes('END PGP') && 'done'));
    if (asked === 'ask') { await type(PASS); await click('Unlock'); }
    const written = await until('armored', async () => { const t = await draft('one'); return t.includes('END PGP MESSAGE') && t; });
    const read = await openpgp.decrypt({
      message: await openpgp.readMessage({ armoredMessage: written.trim() }),
      decryptionKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
      verificationKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
      expectSigned: true,
    });
    check('the recipient can read it, signed', read.data === 'Meet at noon', read.data);
    check('the other draft is untouched', (await draft('two')) === 'Second draft');
    await go('https://mail.google.com/reply');
    await until('reply button', async () => (await drafts()) === 1);
    await pressDraft(0);
    check('a folded quote stops it', await until('folded', async () => (await dialog()).includes('Show the quoted text first')) && (await draft('one')) === 'Reply');
    await click('OK');
    await run(() => document.querySelector('[aria-label="Show trimmed content"]').remove());
    await pressDraft(0);
    await until('reply dialog', async () => (await dialog()).includes('Recipients'));
    check('a reply ignores the addresses in the thread', (await to()) === 'bob@example.com', await to());
    await click('Cancel');

    // Encrypts two files from the draft.
    await pressDraft(0);
    await until('file dialog', async () => (await dialog()).includes('Recipients'));
    await ui(function () {
      const mode = this.querySelector('.dialog select');
      mode.value = 'files';
      mode.dispatchEvent(new Event('change'));
      const files = new DataTransfer();
      for (const name of ['one.txt', 'two.txt']) files.items.add(new File([`File ${name}`], name));
      this.querySelector('.dialog input[type=file]').files = files.files;
    });
    await click('Apply');
    const done = await until('files result', async () => { const t = await dialog(); return /Files encrypted|Not all files|Could not|Nothing/.test(t) && t; });
    const saved = await until('encrypted downloads', async () => ['one.txt.pgp', 'two.txt.pgp'].every((n) => readdirSync(downloads).includes(n) && readFileSync(join(downloads, n)).length > 0));
    const file = await openpgp.decrypt({
      message: await openpgp.readMessage({ binaryMessage: readFileSync(join(downloads, 'two.txt.pgp')) }),
      decryptionKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
    });
    check('encrypts several files the recipient can open', saved && file.data === 'File two.txt', done);
    await click('OK');
  }

  await go(`moz-extension://${info.host}/options.html`);
  await until('services', ticked);
  await tick('icloud');
  check('turning iCloud Mail off gives its access back', await has([], 'iCloud Mail is off') && (await sites()) === 'mail.google.com', await sites());
  await go('https://www.icloud.com/mail/plain');
  await sleep(500);
  check('nothing runs on iCloud any more', (await button()) === null);
  }
} catch (err) { failed++; console.log('FAIL', err.message); }
clearTimeout(timeout);
await Promise.race([cmd('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}), sleep(3000)]);
await Promise.race([exited, sleep(5000).then(() => firefox.kill('SIGKILL'))]);
socket.destroy(); site.closeAllConnections(); site.close(); proxy.closeAllConnections(); proxy.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
