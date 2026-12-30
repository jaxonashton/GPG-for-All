// Runs build/chromium in a hidden Chrome with a throwaway profile, against a
// mock www.icloud.com, mail.google.com, Outlook and mail.yahoo.com. The real pages may be laid out differently.
//   npm run chromium && npm run test:chrome
//   npm run chromium:compose && COMPOSE=1 npm run test:chrome
//   npm run chromium:preview && PREVIEW=1 npm run test:chrome   (creating and backing up a key)
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as openpgp from 'openpgp';
import { keyFlow } from './keys.mjs';
import { CSP, EVIL, HOST_ID, PASS, bob, corsFor, me, pageFor, redirectFor, sealed } from './pages.mjs';
import { signatureChecks } from './signatures.mjs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const PREVIEW = process.env.PREVIEW === '1';
// Previews have the compose button too.
const COMPOSE = PREVIEW || process.env.COMPOSE === '1';
const SIGNATURES = process.env.SIGNATURES === '1';
const BUILD = `build/chromium${PREVIEW ? '-preview' : COMPOSE ? '-compose' : SIGNATURES ? '-signatures' : ''}`;
const offByDefault = ',outlook:false,microsoft365:false,yahoo:false';

const profile = mkdtempSync(join(tmpdir(), 'gpgmail-'));
const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--use-mock-keychain', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let id = 0; let buffer = '';
const waiting = new Map(); const listeners = [];
chrome.stdio[4].on('data', (d) => {
  buffer += d;
  for (let i; (i = buffer.indexOf('\0')) >= 0;) {
    const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
    if (!m.id) { listeners.forEach((f) => f(m)); continue; }
    const [ok, fail, method] = waiting.get(m.id); waiting.delete(m.id);
    if (m.error) fail(new Error(`${method}: ${m.error.message}`)); else ok(m.result);
  }
});
const cdp = (method, params = {}, sessionId) => new Promise((ok, fail) => {
  waiting.set(++id, [ok, fail, method]);
  chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
});
const until = async (name, f) => {
  for (let i = 0; i < 50; i++) { const v = await f().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 150)); }
  throw new Error(`timed out: ${name}`);
};
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : detail); };
const timeout = setTimeout(() => { console.log('FAIL overall timeout'); chrome.kill(); process.exit(1); }, 90000);

async function open(url, setup) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Page.enable', {}, sessionId);
  if (setup) await setup(sessionId);
  await cdp('Page.navigate', { url }, sessionId);
  const evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  return { sessionId, evaluate, frames: frames.get(sessionId) || [] };
}
// Frames from another site run in their own process, with their own session.
const frames = new Map();
const mock = async (sessionId) => {
  frames.set(sessionId, []);
  listeners.push((m) => {
    if (m.method !== 'Target.attachedToTarget' || m.sessionId !== sessionId) return;
    const child = m.params.sessionId;
    frames.get(sessionId).push(child);
    intercept(child).catch(() => {}).then(() => cdp('Runtime.runIfWaitingForDebugger', {}, child)).catch(() => {});
  });
  await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  await intercept(sessionId);
};
const intercept = async (sessionId) => {
  listeners.push((m) => {
    if (m.method !== 'Fetch.requestPaused' || m.sessionId !== sessionId) return;
    const { pathname, host } = new URL(m.params.request.url);
    const elsewhere = redirectFor(pathname);
    if (elsewhere) { cdp('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 302, responseHeaders: [{ name: 'location', value: elsewhere }] }, sessionId); return; }
    const cors = Object.entries(corsFor(host, m.params.request.headers.Origin)).map(([name, value]) => ({ name, value }));
    const body = pageFor(pathname);
    cdp('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }, { name: 'content-security-policy', value: CSP }, ...cors], body: Buffer.from(body).toString('base64') }, sessionId);
  });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
};
// Every frame's closed shadow root, reached through the debugger.
async function roots(page) {
  const found = [];
  for (const sessionId of [page.sessionId, ...page.frames]) {
    const { root } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
    (function walk(n) {
      if (n.attributes?.includes(HOST_ID)) found.push(...(n.shadowRoots || []).map((s) => ({ sessionId, nodeId: s.nodeId })));
      if (n.contentDocument) walk(n.contentDocument);
      (n.children || []).forEach(walk);
    }(root));
  }
  return found;
}
async function each(page, fn, ...args) {
  const out = [];
  for (const node of await roots(page)) {
    const { object } = await cdp('DOM.resolveNode', { nodeId: node.nodeId }, node.sessionId);
    const r = await cdp('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), returnByValue: true }, node.sessionId);
    out.push(r.result.value);
  }
  return out;
}
// Hiding the subject is only in previews.
async function testSubject(options) {
  await options.evaluate('window.confirm = () => true'); // replacing the key left by the key test asks first
  await options.evaluate(`document.getElementById('key').value=${JSON.stringify(me.privateKey)};document.querySelector('#form button').click()`);
  await until('my key', () => options.evaluate("document.getElementById('current').textContent.includes('me@example.com')"));
  await options.evaluate(`document.getElementById('pubkey').value=${JSON.stringify(bob.publicKey)};document.querySelector('#pubform button').click()`);
  await until('bob key', () => options.evaluate("document.getElementById('pubkeys').textContent.includes('bob@example.com')"));

  const composing = await open('https://mail.google.com/compose', mock);
  await until('draft buttons', async () => (await drafts(composing)).length === 2);
  await pressDraft(composing, 0);
  await until('dialog', async () => (await dialog(composing)).includes('Recipients'));
  await click(composing, 'Apply');
  const asked = await until('passphrase or result', async () => ((await dialog(composing)).includes('Passphrase needed') ? 'ask'
    : (await composing.evaluate("document.querySelector('#one input').value")) === 'Encrypted message' && 'done'));
  if (asked === 'ask') { await type(composing, PASS); await click(composing, 'Unlock'); }
  check('the subject is replaced', await until('subject', () => composing.evaluate("document.querySelector('#one input').value === 'Encrypted message'")));
  const written = await composing.evaluate("document.querySelector('#one [role=textbox]').innerText");
  const opened = await openpgp.decrypt({
    message: await openpgp.readMessage({ armoredMessage: written.trim() }),
    decryptionKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
  });
  check('the real subject is inside', opened.data === 'Subject: Plans\n\nMeet at noon', JSON.stringify(opened.data));
  check('the other draft keeps its subject', (await composing.evaluate("document.querySelector('#two input').value")) === 'Other');

  const reply = await open('https://mail.google.com/reply-subject', mock);
  await until('reply buttons', async () => (await drafts(reply)).length === 2);
  for (const i of [0, 1]) {
    await pressDraft(reply, i);
    await until('reply dialog', async () => (await dialog(reply)).includes('Recipients'));
    const offered = (await each(reply, function () { return this.querySelector('.dialog label.inline')?.hidden === false; })).includes(true);
    check(`reply ${i + 1} keeps its subject, and says so`, !offered && (await dialog(reply)).includes('its subject is not hidden'));
    await click(reply, 'Cancel');
  }

  const reading = await open('https://mail.google.com/titled', mock);
  await until('decrypt button', async () => (await buttons(reading)).includes(true));
  await click(reading, 'Decrypt');
  const shown = await until('plaintext', async () => {
    if ((await dialog(reading)).includes('Passphrase needed')) { await type(reading, PASS); await click(reading, 'Unlock'); }
    const t = await reading.evaluate('document.body.innerText');
    return t.includes('Meet at noon') && t;
  });
  check('shows the hidden subject as a heading', shown.includes('Subject: Plans') && shown.split('Subject:').length === 2, shown);
}
async function testKeys(options) {
  const downloads = join(profile, 'downloads');
  mkdirSync(downloads);
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  let dialogs = 0;
  listeners.push((m) => { if (m.method === 'Page.javascriptDialogOpening') dialogs++; });
  await keyFlow({
    run: (fn, ...args) => options.evaluate(`(${fn})(...${JSON.stringify(args)})`),
    answer: async (accept) => {
      await until('confirm box', async () => dialogs > 0);
      dialogs--;
      await cdp('Page.handleJavaScriptDialog', { accept }, options.sessionId);
    },
    setFile: async (selector, path) => {
      const { root } = await cdp('DOM.getDocument', {}, options.sessionId);
      const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector }, options.sessionId);
      await cdp('DOM.setFileInputFiles', { nodeId, files: [path] }, options.sessionId);
    },
  }, { downloads, until, check });
}
// Test builds show the button only when there is something to open.
async function testSmartButton(options) {
  const send = (message) => options.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  const shows = async (page) => (await buttons(page)).includes(true);
  const settle = () => new Promise((r) => setTimeout(r, 2000));
  const text = (page) => page.evaluate('document.body.innerText');
  await send({ type: 'removeKey' });
  await send({ type: 'saveKey', privateKey: me.privateKey });
  await send({ type: 'addPublicKeys', armored: bob.publicKey });

  const plain = await open('https://mail.google.com/plain', mock);
  await settle();
  check('no button on an ordinary email', !(await shows(plain)));

  const gmail = await open('https://mail.google.com/direct', mock);
  check('button on an encrypted email', await until('smart button', () => shows(gmail)));
  await click(gmail, 'Decrypt');
  await until('smart passphrase', async () => (await dialog(gmail)).includes('Passphrase needed'));
  await type(gmail, PASS); await click(gmail, 'Unlock');
  await until('smart text', async () => (await text(gmail)).includes('Secret one'));
  check('button goes once it is all decrypted', await until('gone', async () => !(await shows(gmail))));

  for (const [path, words, name] of [['clearsigned', 'Signed by bob', 'a signed-only email is checked'], ['clearsigned-changed', 'signature is invalid', 'a changed one is called out']]) {
    const page = await open(`https://mail.google.com/${path}`, mock);
    await until(`${path} button`, () => shows(page));
    const label = (await each(page, function () { return this.querySelector('.fab.decrypt').textContent; }))[0];
    check('its button says Check signature', label.includes('Check signature'), label);
    await click(page, 'Check signature');
    const report = await until(path, async () => { const s = await dialog(page); return s.includes(words) && s; });
    check(name, report.includes('Signature check'), report);
    const read = await text(page);
    check('shows the signed text, without claiming a good signature', read.includes('On two lines') && read.includes('Regards') && !read.includes('BEGIN PGP') && !read.includes('Signed by'), read);
    check('warns in the text only when the signature is bad', read.includes('WARNING') === path.endsWith('changed'), read);
  }

  for (const path of ['mime', 'mime-links', 'pgp-file']) {
    const page = await open(`https://mail.google.com/${path}`, mock);
    check(`button for an attachment (${path})`, await until(path, () => shows(page)));
    if (path !== 'pgp-file') continue;
    await click(page, 'Decrypt');
    check('says to download a .pgp file', await until('pgp steps', async () => (await dialog(page)).includes('download it, then choose')));
  }

  await cdp('Runtime.evaluate', { expression: "document.querySelector('#services input[name=icloud]').click()", userGesture: true }, options.sessionId);
  await until('icloud on', () => options.evaluate("document.getElementById('services-status').textContent.includes('iCloud Mail is on')"));
  const framed = await open('https://www.icloud.com/mail/real', mock);
  check('iCloud: button for an email in a frame', await until('framed', () => shows(framed)));
  const signedFrame = await open('https://www.icloud.com/mail/clearsigned-frame', mock);
  await until('signed frame button', () => shows(signedFrame));
  await click(signedFrame, 'Check signature');
  check('iCloud: checks a signed email in a frame', await until('signed in frame', async () => (await dialog(signedFrame)).includes('Signed by bob')));
  const quiet = await open('https://www.icloud.com/mail/plain', mock);
  await settle();
  check('iCloud: no button on an ordinary email', !(await shows(quiet)));

  const file = join(profile, 'from-settings.asc');
  writeFileSync(file, sealed);
  const { root } = await cdp('DOM.getDocument', {}, options.sessionId);
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#openfile' }, options.sessionId);
  await cdp('DOM.setFileInputFiles', { nodeId, files: [file] }, options.sessionId);
  await options.evaluate(`document.getElementById('openpass').value=${JSON.stringify(PASS)};document.querySelector('#openform button').click()`);
  check('settings open a chosen file', await until('opened', () => options.evaluate("document.getElementById('opened').textContent.includes('Sealed text')")));
}
const buttons = async (page) => (await each(page, function () { return !this.querySelector('.fab.decrypt').hidden; }));
// The closed shadow roots holding the button under each draft.
async function drafts(page) {
  const { root } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, page.sessionId);
  const found = [];
  (function walk(n) {
    if (n.attributes?.includes('data-gpgmail-compose')) found.push(n.shadowRoots[0].nodeId);
    (n.children || []).forEach(walk);
  }(root));
  return found;
}
const pressDraft = async (page, i) => {
  const { object } = await cdp('DOM.resolveNode', { nodeId: (await drafts(page))[i] }, page.sessionId);
  await cdp('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: "function () { this.querySelector('button').click(); }" }, page.sessionId);
};
const click = (page, text) => each(page, function (t) { [...this.querySelectorAll('button')].filter((b) => b.textContent.includes(t) && !b.hidden).pop()?.click(); }, text);
const dialog = async (page) => (await each(page, function () { return this.querySelector('.dialog')?.textContent || ''; })).join('');
const type = (page, text) => each(page, function (t) { const i = this.querySelector('input[type=password]'); if (i) i.value = t; }, text);

run: try {
  // Nothing can click Chrome's permission prompt here, so this copy already has
  // the access that people grant when they turn a service on.
  const copy = join(profile, 'extension-under-test');
  cpSync(BUILD, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_host_permissions;
  writeFileSync(join(copy, 'manifest.json'), JSON.stringify(manifest));
  const { id: ext } = await cdp('Extensions.loadUnpacked', { path: copy });
  const options = await open(`chrome-extension://${ext}/options.html`);
  if (PREVIEW) {
    await testKeys(options);
    await testSubject(options);
    await testSmartButton(options);
  }
  else {
  await until('settings', () => options.evaluate("document.getElementById('current').textContent.includes('No key saved')"));
  await options.evaluate(`document.getElementById('key').value=${JSON.stringify(me.privateKey)};document.querySelector('#form button').click()`);
  check('settings page saves a key', await until('save', () => options.evaluate("document.getElementById('current').textContent.includes('me@example.com')")));

  if (SIGNATURES) {
    let page;
    await signatureChecks({
      check, until,
      addKey: async (key) => {
        await options.evaluate(`document.getElementById('pubstatus').textContent='';document.getElementById('pubkey').value=${JSON.stringify(key)};document.querySelector('#pubform button').click()`);
        return until('public key', () => options.evaluate("document.getElementById('pubform').offsetParent !== null && document.getElementById('pubstatus').textContent"));
      },
      visit: async (url) => { page = await open(url, mock); await until('button', async () => (await buttons(page)).includes(true)); },
      click: (text) => click(page, text),
      dialog: () => dialog(page),
      typePassphrase: (text) => type(page, text),
      boxes: () => page.evaluate("[...document.querySelectorAll('[data-gpgmail-decrypted]')].map((b) => `${b.firstChild.textContent} ${b.style.borderLeftColor}`)"),
    });
    break run;
  }

  // Chrome turns an extension off after an update that adds to this list.
  const built = readFileSync(`${BUILD}/manifest.json`, 'utf8');
  const warnings = await options.evaluate(`chrome.management.getPermissionWarningsByManifest(${JSON.stringify(built)})`);
  check('installing or updating only asks for Gmail', warnings.length === 1 && warnings[0].includes('mail.google.com'), JSON.stringify(warnings));
  const ticked = () => options.evaluate("[...document.querySelectorAll('#services input')].map((b) => `${b.name}:${b.checked}`).join()");
  check('Gmail starts on and iCloud Mail off', (await until('services', ticked)) === `gmail:true,icloud:false${offByDefault}`, await ticked());
  const tick = (name) => cdp('Runtime.evaluate', { expression: `document.querySelector('#services input[name=${name}]').click()`, userGesture: true }, options.sessionId);
  const status = (words) => until(words, () => options.evaluate(`document.getElementById('services-status').textContent.includes(${JSON.stringify(words)})`));
  const early = await open('https://www.icloud.com/mail/', mock);
  await until('early page', async () => (await early.evaluate('document.body.innerText')).includes('Inbox'));
  await new Promise((r) => setTimeout(r, 500));
  check('nothing runs on iCloud until it is turned on', (await roots(early)).length === 0);
  await tick('icloud');
  check('iCloud Mail can be turned on beside Gmail', await status('iCloud Mail is on') && (await ticked()) === `gmail:true,icloud:true${offByDefault}`, await ticked());

  const mail = await open('https://www.icloud.com/mail/', mock);
  await until('button', async () => (await buttons(mail)).includes(true));
  const shown = await buttons(mail);
  check('one button, in the main page, with emails in nested frames', shown.length === 1 && shown[0], JSON.stringify(shown));
  await until('nested email', async () => (await mail.evaluate("document.querySelector('iframe').contentDocument.querySelector('iframe').contentDocument.body.innerText")).includes('Hi there'));
  await new Promise((r) => setTimeout(r, 500)); // let the frames' scripts start
  await click(mail, 'Decrypt');
  await until('passphrase', async () => (await dialog(mail)).includes('Passphrase needed'));
  await type(mail, 'nope'); await click(mail, 'Unlock');
  check('wrong passphrase is rejected', await until('wrong', async () => (await dialog(mail)).includes('Wrong passphrase')));
  await type(mail, PASS); await click(mail, 'Unlock');
  const inner = "document.querySelector('iframe').contentDocument.querySelector('iframe').contentDocument.body.innerText";
  const text = await until('plaintext', async () => { const t = await mail.evaluate(inner); return t.includes('Secret one') && t; });
  check('decrypts in place and keeps the rest', text.includes('Hi there') && text.includes('Regards') && text.includes('Decrypted with GPG for Gmail'), text);
  check('HTML in a message stays text', text.includes('<script>'), text);
  await click(mail, 'Decrypt');
  check('says so when nothing is left to decrypt', await until('nothing', async () => (await dialog(mail)).includes('Nothing to decrypt')));
  const stored = await options.evaluate("chrome.storage.local.get().then(Object.keys)");
  check('passphrase is not saved', !stored.includes('passphrase'), stored.join());

  const frameText = async (page, i = 0) => (await cdp('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, page.frames[i])).result.value;
  const ready = async (page, count) => {
    await until('email frames', async () => page.frames.length === count && (await Promise.all(page.frames.map((f, i) => frameText(page, i)))).every((t) => t !== ''));
    await new Promise((r) => setTimeout(r, 500));
  };
  const place = "const b = this.querySelector('.fab.decrypt').getBoundingClientRect(); return [innerWidth - b.right, innerHeight - b.bottom].join();";
  const corner = async (page) => (await each(page, new Function(place))).join(';');

  const real = await open('https://www.icloud.com/mail/real', mock);
  await ready(real, 2);
  check('real layout: one button for a conversation of two emails', (await buttons(real)).length === 1);
  const icloudCorner = await corner(real);
  check('button is in the lower right corner', icloudCorner === '24,24', icloudCorner);
  // Lock the key again, so the passphrase box has to open.
  await options.evaluate("chrome.storage.session.clear()");
  await click(real, 'Decrypt');
  await until('real passphrase', async () => (await dialog(real)).includes('Passphrase needed'));
  await type(real, PASS); await click(real, 'Unlock');
  check('real layout: decrypts both, asking once', await until('real text', async () => (await frameText(real, 0)).includes('Secret one') && (await frameText(real, 1)).includes('Secret one')));
  check('no box left open', (await dialog(real)) === '');

  const folded = await open('https://www.icloud.com/mail/real-folded', mock);
  await until('folded frame', async () => folded.frames.length === 1);
  await new Promise((r) => setTimeout(r, 700));
  await click(folded, 'Decrypt');
  check('explains See More when the message is folded away', await until('see more', async () => (await dialog(folded)).includes('See More')));
  await click(folded, 'Cancel');
  await cdp('Runtime.evaluate', { expression: "document.querySelector('.fold').classList.remove('fold')" }, folded.frames[0]);
  await click(folded, 'Decrypt');
  check('decrypts after unfolding', await until('unfolded text', async () => (await frameText(folded)).includes('Secret one')));

  const photos = await open('https://www.icloud.com/photos/', mock);
  await until('photos loaded', async () => (await buttons(photos)).length === 1);
  check('no button in other iCloud apps', !(await buttons(photos)).includes(true));
  await photos.evaluate("history.pushState({}, '', '/mail/')");
  check('button appears on switching to Mail', await until('switch', async () => (await buttons(photos)).includes(true)));

  const direct = await open('https://www.icloud.com/mail/direct', mock);
  await until('direct button', async () => (await buttons(direct)).includes(true));
  await click(direct, 'Decrypt');
  check('also works without frames, key still unlocked', await until('direct text', async () => (await direct.evaluate('document.body.innerText')).includes('Secret one')));
  const plain = await open('https://www.icloud.com/mail/plain', mock);
  check('button shows on an ordinary email, as in Gmail', await until('plain', async () => (await buttons(plain)).includes(true)));

  const gmail = await open('https://mail.google.com/direct', mock);
  await until('gmail button', async () => (await buttons(gmail)).includes(true));
  await click(gmail, 'Decrypt');
  check('Gmail decrypts with the same key', await until('gmail text', async () => (await gmail.evaluate('document.body.innerText')).includes('Secret one')));
  const gmailPlain = await open('https://mail.google.com/plain', mock);
  check('Gmail still always shows its button', await until('gmail plain', async () => (await buttons(gmailPlain)).includes(true)));
  check('Gmail and iCloud put the button in the same place', (await corner(gmailPlain)) === icloudCorner);
  const editor = "document.querySelector('[role=textbox]').innerHTML";
  const drafting = await open('https://mail.google.com/drafting', mock);
  await until('drafting button', async () => (await buttons(drafting)).includes(true));
  const written = await drafting.evaluate(editor);
  await click(drafting, 'Decrypt');
  await until('drafting result', async () => (await dialog(drafting)).includes('Nothing to decrypt') || (await drafting.evaluate('document.body.innerText')).includes('Secret one'));
  check('Decrypt leaves a draft alone', (await drafting.evaluate(editor)) === written && (await dialog(drafting)).includes('Nothing to decrypt'));
  const replying = await open('https://mail.google.com/replying', mock);
  await until('replying button', async () => (await buttons(replying)).includes(true));
  const quoted = await replying.evaluate(editor);
  await click(replying, 'Decrypt');
  await until('replying result', async () => (await replying.evaluate('document.body.innerText')).includes('Secret one'));
  check('decrypts the received email, not the quote in the reply', (await replying.evaluate(editor)) === quoted
    && (await replying.evaluate("document.querySelector('#received').innerText")).includes('Secret one')
    && (await replying.evaluate("document.querySelector('[name=subjectbox]').value")) === 'Re: Plans');
  const gmailFrames = await open('https://mail.google.com/mail/', mock);
  await until('gmail frames', async () => (await gmailFrames.evaluate(inner)).includes('Hi there'));
  await until('gmail frames button', async () => (await buttons(gmailFrames)).length > 0);
  check('Gmail still runs in the main page only', (await buttons(gmailFrames)).length === 1);

  const covered = await open('https://mail.google.com/composing', mock);
  await until('composing button', async () => (await buttons(covered)).includes(true));
  const reachable = () => covered.evaluate("(() => { const b = document.getElementById('discard').getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2).id === 'discard'; })()");
  const style = (css) => covered.evaluate(`document.querySelector('[role=dialog]').style.cssText += ${JSON.stringify(css)}`);
  const moved = async (name, test) => check(name, await until(name, async () => test((await corner(covered)).split(',').map(Number))), await corner(covered));
  await moved('button moves left of a compose window', ([right, bottom]) => right > 516 && bottom === 24);
  check('Discard draft can be clicked', await reachable());
  await style(';width:260px;height:40px');
  await moved('and left of a minimized one', ([right, bottom]) => right > 276 && right < 516 && bottom === 24);
  await style(';left:40px;right:40px;top:80px;bottom:40px;width:auto;height:auto');
  await moved('goes to the top when compose fills the screen', ([right, bottom]) => right === 24 && bottom > 400);
  check('Discard draft can be clicked there too', await reachable());
  await style(';display:none');
  await moved('and back when compose closes', ([right, bottom]) => right === 24 && bottom === 24);

  const gmailMime = await open('https://mail.google.com/mime', mock);
  await until('mime button', async () => (await buttons(gmailMime)).includes(true));
  await click(gmailMime, 'Decrypt');
  const opened = async (page) => { const t = await dialog(page); return t.includes('Hidden subject') && t; };
  const shownEmail = await until('mime email', () => opened(gmailMime));
  check('Gmail: opens a PGP/MIME email in one click', shownEmail.includes('Sealed text') && shownEmail.includes('page.html'), shownEmail);
  check('says the From line proves nothing', shownEmail.includes('prove who sent it'), shownEmail);

  // Gmail opens links itself, in a tab. This page tries the same with Save.
  const downloads = join(profile, 'downloads');
  mkdirSync(downloads);
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await gmailMime.evaluate(`document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a) { e.preventDefault(); window.caught = a.href; } }, true)`);
  const tabs = async () => (await cdp('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
  const before = await tabs();
  await click(gmailMime, 'Save');
  const saved = await until('download', async () => readdirSync(downloads).includes('page.html') && readFileSync(join(downloads, 'page.html'), 'utf8')).catch(() => '');
  check('Save downloads the file as it was', saved === EVIL, saved);
  check('the page cannot catch Save, and no tab opens', !(await gmailMime.evaluate('window.caught || ""')) && (await tabs()) === before);

  const gmailElsewhere = await open('https://mail.google.com/mime-elsewhere', mock);
  await until('elsewhere button', async () => (await buttons(gmailElsewhere)).includes(true));
  await click(gmailElsewhere, 'Decrypt');
  const elsewhere = await until('elsewhere', async () => { const t = await dialog(gmailElsewhere); return /Hidden subject|Could not fetch/.test(t) && t; });
  check('Gmail: follows a download to another Google address', elsewhere.includes('Sealed text'), elsewhere);

  const gmailLinks = await open('https://mail.google.com/mime-links', mock);
  await until('links button', async () => (await buttons(gmailLinks)).includes(true));
  await click(gmailLinks, 'Decrypt');
  const linked = await until('linked', async () => { const t = await dialog(gmailLinks); return /Hidden subject|Could not|Nothing/.test(t) && t; });
  check('Gmail: finds the attachment by its link', linked.includes('Sealed text'), linked);

  const file = join(profile, 'encrypted (1).asc');
  writeFileSync(file, sealed);
  const icloudMime = await open('https://www.icloud.com/mail/real-mime', mock);
  await ready(icloudMime, 1);
  await click(icloudMime, 'Decrypt');
  check('iCloud: spots encrypted.asc and says what to do', await until('steps', async () => (await dialog(icloudMime)).includes('Click encrypted.asc in the email')));
  await click(icloudMime, 'Choose file');
  const input = await until('file box', async () => {
    const [root] = await roots(icloudMime);
    return (await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' }, root.sessionId)).nodeId;
  });
  await cdp('DOM.setFileInputFiles', { files: [file], nodeId: input }, icloudMime.sessionId);
  await each(icloudMime, function () { this.querySelector('.dialog .primary').click(); });
  check('iCloud: opens the chosen file', (await until('chosen email', () => opened(icloudMime))).includes('Sealed text'));

  {
    await tick('outlook');
    check('Outlook.com can be turned on', await status('Outlook.com / Hotmail / Live is on'));
    const outlook = await open('https://outlook.live.com/mail/outlook', mock);
    await until('outlook button', async () => (await buttons(outlook)).includes(true));
    // Like the real page, act on keys that don't come from one of its own fields.
    await outlook.evaluate("window.shortcuts = []; document.addEventListener('keydown', (e) => window.shortcuts.push(e.key))");
    await options.evaluate("chrome.storage.session.clear()");
    await click(outlook, 'Decrypt');
    await until('outlook passphrase', async () => (await dialog(outlook)).includes('Passphrase needed'));
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'n', text: 'n' }, outlook.sessionId);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n' }, outlook.sessionId);
    const caught = await outlook.evaluate('window.shortcuts.join()');
    check('typing the passphrase sets off no page shortcuts', caught === '', caught);
    await type(outlook, PASS); await click(outlook, 'Unlock');
    const read = await until('outlook text', async () => { const t = await outlook.evaluate("document.querySelector('[role=document]').innerText"); return t.includes('Secret one') && t; });
    check('Outlook.com decrypts in place', read.includes('Hi there') && read.includes('Regards'), read);
    await outlook.evaluate("history.pushState({}, '', '/calendar/view/month')");
    check('no button in the Outlook calendar', await until('calendar', async () => !(await buttons(outlook)).includes(true)));
    await tick('microsoft365');
    check('Microsoft 365 can be turned on', await status('Microsoft 365 is on'));
    for (const host of ['outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft']) {
      const work = await open(`https://${host}/mail/outlook`, mock);
      check(`Decrypt button on ${host}`, await until(host, async () => (await buttons(work)).includes(true)));
    }
  }

  {
    await tick('yahoo');
    check('Yahoo Mail can be turned on', await status('Yahoo Mail is on'));
    const yahoo = await open('https://mail.yahoo.com/d/folders/1', mock);
    await until('yahoo button', async () => (await buttons(yahoo)).includes(true));
    await options.evaluate("chrome.storage.session.clear()");
    await click(yahoo, 'Decrypt');
    await until('yahoo passphrase', async () => (await dialog(yahoo)).includes('Passphrase needed'));
    await type(yahoo, PASS); await click(yahoo, 'Unlock');
    const read = await until('yahoo text', async () => { const t = await yahoo.evaluate("document.querySelector('[role=main]').innerText"); return t.includes('Secret one') && t; });
    check('Yahoo Mail decrypts in place', read.includes('Hi there') && read.includes('Regards'), read);
  }

  const composing = await open('https://mail.google.com/compose', mock);
  await until('compose page', async () => (await buttons(composing)).includes(true));
  await new Promise((r) => setTimeout(r, 1200));
  const draft = (page, id) => page.evaluate(`document.querySelector('#${id} [role=textbox]').innerText`);
  if (!COMPOSE) {
    check('a normal build adds nothing to drafts', (await drafts(composing)).length === 0);
    check('and has no public key settings', await options.evaluate("document.getElementById('pubform').offsetParent === null"));
  } else {
    await options.evaluate(`document.getElementById('pubkey').value=${JSON.stringify(bob.publicKey)};document.querySelector('#pubform button').click()`);
    check('settings save a public key', await until('pubkey', () => options.evaluate("document.getElementById('pubkeys').textContent.includes('bob@example.com')")));
    check('one button under each draft, and no floating one', (await drafts(composing)).length === 2
      && (await each(composing, function () { return this.querySelector('.fab.compose').hidden; }))[0]);
    const to = async (page) => (await each(page, function () { return this.querySelector('.dialog input[type=text]').value; }))[0];
    await pressDraft(composing, 1);
    await until('second dialog', async () => (await dialog(composing)).includes('Recipients'));
    check('an empty To field stays empty, not filled from the inbox', (await to(composing)) === '', await to(composing));
    check('warns about an attached file', (await dialog(composing)).includes('Attached files are sent as they are'));
    const choices = (await each(composing, function () {
      return [...this.querySelectorAll('.dialog option')].map((o) => o.value).join()
        + [...this.querySelectorAll('.dialog label.inline, .dialog input[type=file]')].filter((el) => el.offsetParent).length;
    }))[0];
    check('offers files, and no subject choice yet', choices === 'encrypt-sign,encrypt,sign,files-sign,files0', choices);
    await click(composing, 'Cancel');
    await pressDraft(composing, 0);
    await until('first dialog', async () => (await dialog(composing)).includes('Recipients'));
    check('recipients come from that draft only', (await to(composing)) === 'bob@example.com', await to(composing));
    check('no attachment warning without one', !(await dialog(composing)).includes('Attached files'));
    await options.evaluate("chrome.storage.session.clear()");
    await click(composing, 'Apply');
    await until('signing passphrase', async () => (await dialog(composing)).includes('Passphrase needed'));
    await type(composing, PASS); await click(composing, 'Unlock');
    const written = await until('armored', async () => { const t = await draft(composing, 'one'); return t.includes('END PGP MESSAGE') && t; });
    const opened = await openpgp.decrypt({
      message: await openpgp.readMessage({ armoredMessage: written.trim() }),
      decryptionKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
      verificationKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
      expectSigned: true,
    });
    check('the recipient can read it, signed', opened.data === 'Meet at noon', opened.data);
    check('the other draft and the subject are untouched', (await draft(composing, 'two')) === 'Second draft'
      && (await composing.evaluate("document.querySelector('#one input').value")) === 'Plans');
    const reply = await open('https://mail.google.com/reply', mock);
    await until('reply button', async () => (await drafts(reply)).length === 1);
    await pressDraft(reply, 0);
    check('a folded quote stops it', await until('folded', async () => (await dialog(reply)).includes('Show the quoted text first'))
      && (await draft(reply, 'one')) === 'Reply');
    await click(reply, 'OK');
    await reply.evaluate("document.querySelector('[aria-label=\\'Show trimmed content\\']').remove()");
    await pressDraft(reply, 0);
    await until('reply dialog', async () => (await dialog(reply)).includes('Recipients'));
    check('a reply ignores the addresses in the thread', (await to(reply)) === 'bob@example.com', await to(reply));
    await click(reply, 'Cancel');

    // Encrypts files from the first draft. A path with no file behind it can't be read.
    const sources = join(profile, 'sources');
    mkdirSync(sources);
    const source = (name, bytes) => { writeFileSync(join(sources, name), bytes); return join(sources, name); };
    const notes = source('notes.txt', 'File secret');
    const big = [source('big1.bin', randomBytes(13 << 20)), source('big2.bin', randomBytes(13 << 20))];
    const encrypt = async (files) => {
      await pressDraft(composing, 0);
      await until('file dialog', async () => (await dialog(composing)).includes('Recipients'));
      await each(composing, function () { const s = this.querySelector('.dialog select'); s.value = 'files-sign'; s.dispatchEvent(new Event('change')); });
      const [root] = await roots(composing);
      const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '.dialog input[type=file]' }, root.sessionId);
      await cdp('DOM.setFileInputFiles', { files, nodeId }, root.sessionId);
      await click(composing, 'Apply');
      const said = await until('files result', async () => {
        const t = await dialog(composing);
        if (t.includes('Passphrase needed')) { await type(composing, PASS); await click(composing, 'Unlock'); return false; }
        return /Files encrypted|Not all files|Could not/.test(t) && t;
      });
      await click(composing, 'OK');
      return said;
    };
    const before = await draft(composing, 'one');
    const done = await encrypt([notes]);
    const pgp = join(downloads, 'notes.txt.pgp');
    await until('encrypted download', async () => readdirSync(downloads).includes('notes.txt.pgp') && readFileSync(pgp).length > 0);
    const file = await openpgp.decrypt({
      message: await openpgp.readMessage({ binaryMessage: readFileSync(pgp) }),
      decryptionKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
      verificationKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
      expectSigned: true,
    });
    check('encrypts a file the recipient can open, signed', file.data === 'File secret' && done.includes('notes.txt.pgp'), done);
    check('and leaves the draft alone', (await draft(composing, 'one')) === before);
    const partway = await encrypt([notes, join(sources, 'gone.txt')]);
    check('a failure partway names what was and was not saved', partway.includes('Saved to your Downloads folder: notes.txt.pgp') && partway.includes('Not encrypted: gone.txt'), partway);
    const heavy = await encrypt(big);
    check('warns when the files together pass 25 MB', heavy.includes('Together they are over 25 MB'), heavy);

    // The saved file opens again through Decrypt and Choose file.
    // A page with no draft in it, so Decrypt finds nothing and offers to choose a file.
    const reading = await open('https://mail.google.com/reply', mock);
    await until('reading button', async () => (await buttons(reading)).includes(true));
    await click(reading, 'Decrypt');
    await until('nothing to decrypt', async () => (await dialog(reading)).includes('Nothing to decrypt'));
    await click(reading, 'Choose file');
    const chooser = await until('file box', async () => {
      const [root] = await roots(reading);
      return (await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '.dialog input[type=file]' }, root.sessionId)).nodeId;
    });
    await cdp('DOM.setFileInputFiles', { files: [pgp], nodeId: chooser }, reading.sessionId);
    await each(reading, function () { this.querySelector('.dialog .primary').click(); });
    await until('opened file', async () => {
      const t = await dialog(reading);
      if (t.includes('Passphrase needed')) { await type(reading, PASS); await click(reading, 'Unlock'); return false; }
      return t.includes('File decrypted');
    });
    const back = await until('decrypted download', async () => readdirSync(downloads).includes('notes.txt') && readFileSync(join(downloads, 'notes.txt'), 'utf8'));
    check('opens the encrypted file again', back === 'File secret', back);
  }

  await tick('gmail');
  check('turning Gmail off hides its button at once', await status('Gmail is off') && await until('gmail off', async () => !(await buttons(gmailPlain)).includes(true)));
  check('iCloud Mail stays on', (await buttons(plain)).includes(true));
  await tick('gmail');
  check('and on again', await until('gmail on', async () => (await buttons(gmailPlain)).includes(true)));
  await tick('icloud');
  await status('iCloud Mail is off');
  const later = await open('https://www.icloud.com/mail/', mock);
  await until('later page', async () => (await later.evaluate('document.body.innerText')).includes('Inbox'));
  await new Promise((r) => setTimeout(r, 500));
  check('nothing runs on iCloud after turning it off', (await roots(later)).length === 0);
  for (const name of process.env.SHOTS ? ['welcome', 'options'] : []) {
    const page = await open(`chrome-extension://${ext}/${name}.html`);
    await until(name, () => page.evaluate("document.querySelectorAll('#services input').length > 0"));
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, page.sessionId);
    writeFileSync(join(process.env.SHOTS, `${name}.png`), data, 'base64');
  }
  }
} catch (err) { failed++; console.log('FAIL', err.message); }
clearTimeout(timeout);
const gone = new Promise((r) => chrome.once('exit', r));
await cdp('Browser.close').catch(() => {});
await gone;
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
