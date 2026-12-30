// Runs on mail.google.com, www.icloud.com, Outlook on the web and mail.yahoo.com. Adds a floating "Decrypt" button.
// When clicked, it finds PGP messages on the page, asks the background to
// decrypt them, and shows the plaintext in place of the ciphertext.
//
// iCloud shows each email in its own frame, from www-mail.icloud-sandbox.com.
// The button and dialogs stay in the main page, as in Gmail. The frames only
// hand over their PGP messages when asked, and show the results.
//
// The original 2015 version depended on Gmail's internal class names, which
// have changed many times since. This one looks for the PGP markers in the
// page text instead, so it doesn't care how Gmail lays out its HTML.
import { api, send } from './browser-api.js';
import { fromBase64 } from './bytes.js';
import { watchService } from './services.js';
import { OUTLOOK_HOSTS, MICROSOFT365_HOSTS } from './outlook-hosts.js';
import { extractPGP, extractSigned, splitSubject, BEGIN_MARKER, END_MARKER, SIGNED_BEGIN, SIGNED_END } from './pgp-blocks.js';
import { describeSignature, isBadSignature } from './signature-text.js';
import { htmlToText } from './message-text.js';

const HOST_ID = 'gpgmail-ui-host';
const DONE_ATTR = 'data-gpgmail-decrypted';
const IS_GMAIL = location.hostname === 'mail.google.com';
const IS_OUTLOOK = OUTLOOK_HOSTS.includes(location.hostname);
const IS_YAHOO = location.hostname === 'mail.yahoo.com';
const IS_TOP = window === window.top;

const host = document.createElement('div');
host.id = HOST_ID;
const shadow = host.attachShadow({ mode: 'closed' });
shadow.innerHTML = `
  <style>
    :host { all: initial; }
    .fab { position: fixed; right: 24px; bottom: 24px; z-index: 2147483646;
      font: 600 14px -apple-system, system-ui, sans-serif; color: #fff; background: #1a73e8;
      border: 0; border-radius: 20px; padding: 10px 18px; cursor: pointer;
      box-shadow: 0 2px 8px rgba(0,0,0,.3); }
    .fab:hover { background: #1765cc; }
    .fab.compose { bottom: 72px; }
    .fab[hidden] { display: none; }
    .fab[disabled] { opacity: .6; cursor: progress; }
    .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 2147483647;
      display: flex; align-items: center; justify-content: center; }
    .dialog { background: #fff; color: #202124; border-radius: 8px; padding: 20px 24px; width: 380px;
      font: 14px -apple-system, system-ui, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.35); }
    .dialog h2 { font-size: 16px; margin: 0 0 8px; }
    .dialog p { margin: 0 0 14px; line-height: 1.4; }
    .dialog input[type=password] { width: 100%; box-sizing: border-box; padding: 8px; font-size: 14px;
      border: 1px solid #bbb; border-radius: 4px; margin-bottom: 10px; }
    .dialog label { display: block; margin-bottom: 14px; }
    .dialog input[type=text], .dialog select { width: 100%; box-sizing: border-box; padding: 8px; font-size: 14px;
      border: 1px solid #bbb; border-radius: 4px; margin: 4px 0 0; background: #fff; color: #202124; }
    .dialog .error { color: #c5221f; }
    .dialog [hidden] { display: none !important; } /* label.inline would show it anyway */
    .dialog.wide { width: 600px; max-width: 90vw; max-height: 80vh; overflow: auto; }
    .dialog .meta { white-space: pre-wrap; color: #5f6368; font-size: 12px; margin: 0 0 8px; }
    .dialog .from-note { color: #5f6368; font-size: 12px; margin: 0 0 12px; }
    .dialog pre.body { white-space: pre-wrap; word-wrap: break-word; background: #f6f8fa; padding: 10px;
      border-radius: 4px; max-height: 40vh; overflow: auto; font: 13px ui-monospace, Menlo, monospace; margin: 0 0 14px; }
    .dialog .att { display: flex; justify-content: space-between; align-items: center; margin: 0 0 6px; }
    .dialog .att button { font: 600 12px -apple-system, system-ui, sans-serif; padding: 4px 10px;
      border-radius: 4px; border: 1px solid #bbb; background: #fff; cursor: pointer; }
    .dialog label.inline { display: flex; gap: 6px; align-items: center; }
    .dialog .sig-ok, .dialog .sig-bad, .dialog .sig-none { white-space: pre-wrap; overflow-wrap: anywhere; }
    .dialog .sig-ok { color: #1e8e3e; } .dialog .sig-bad { color: #c5221f; } .dialog .sig-none { color: #5f6368; }
    .buttons { display: flex; justify-content: flex-end; gap: 8px; }
    .buttons button { font: 600 13px -apple-system, system-ui, sans-serif; padding: 7px 14px;
      border-radius: 4px; border: 1px solid #bbb; background: #fff; cursor: pointer; }
    .buttons button.primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
  </style>
  <button class="fab compose" type="button" hidden>🔒 Encrypt / Sign</button>
  <button class="fab decrypt" type="button" hidden>🔓 Decrypt</button>
`;
// Keys typed in our boxes must not reach the page: Outlook and others treat
// single letters as shortcuts, and can't tell that someone is typing.
for (const type of ['keydown', 'keypress', 'keyup']) shadow.addEventListener(type, (e) => e.stopPropagation());
const fab = shadow.querySelector('.fab.decrypt');
const composeFab = shadow.querySelector('.fab.compose');
fab.addEventListener('click', () => {
  fab.disabled = true;
  decryptPage()
    .catch((err) => showMessage('Something went wrong', err.message))
    .finally(() => { fab.disabled = false; });
});
composeFab.addEventListener('click', () => protectCompose(lastBody).catch((err) => showMessage('Something went wrong', err.message)));

function mount() {
  if (!document.getElementById(HOST_ID)) document.body.appendChild(host);
}
// The sites rebuild large parts of the page; put the button back if it is removed.
let isOn = false; // people choose their email services in settings
if (IS_GMAIL) {
  watchService('gmail', (on) => { isOn = on; showButton(); });
  mount();
  new MutationObserver(mount).observe(document.body, { childList: true });
} else if (IS_TOP) {
  // www.icloud.com is also Photos, Notes and the rest, and Outlook has a
  // calendar and contacts. Both switch between them without loading a new page.
  // mail.yahoo.com is only mail.
  const update = () => {
    mount();
    showButton();
  };
  const outlookService = MICROSOFT365_HOSTS.includes(location.hostname) ? 'microsoft365' : 'outlook';
  watchService(IS_YAHOO ? 'yahoo' : IS_OUTLOOK ? outlookService : 'icloud', (on) => { isOn = on; update(); });
  setInterval(update, 1000);
}

// Gmail's compose windows open over the button's corner, where it would cover
// Discard draft. While one is there, move left of it, or to the top of the page
// if there is no room. A minimized or full-screen window counts too.
function avoidCompose() {
  if (fab.hidden) return;
  const stacked = !composeFab.hidden; // Encrypt / Sign sits above Decrypt
  const width = Math.max(fab.offsetWidth, stacked ? composeFab.offsetWidth : 0);
  const height = fab.offsetHeight + (stacked ? 48 : 0);
  const windows = [...document.querySelectorAll('[role="dialog"]')]
    .filter((el) => el.querySelector(`input[name="subjectbox"], ${BODY_SELECTOR}`))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width && r.height)
    .sort((a, b) => b.right - a.right);
  let right = 24;
  for (const r of windows) {
    if (r.left < innerWidth - right && r.right > innerWidth - right - width
      && r.top < innerHeight - 24 && r.bottom > innerHeight - 24 - height) right = Math.ceil(innerWidth - r.left) + 12;
  }
  const top = right + width > innerWidth;
  for (const [button, offset] of [[fab, 0], [composeFab, 48]]) {
    button.style.right = `${top ? 24 : right}px`;
    button.style.top = top ? `${8 + offset}px` : 'auto';
    button.style.bottom = top ? 'auto' : `${24 + offset}px`;
  }
}
if (IS_GMAIL) setInterval(avoidCompose, 300);

// In test builds the button appears only when there is something to open.
// Released builds show it whenever the service is on.
let inFrame = null; // what an iCloud email frame last said it has

function showButton() {
  if (!IS_TOP) return;
  const here = IS_GMAIL || IS_YAHOO || /^\/([a-z]{2}-[a-z]{2}\/)?mail(\/|$)/.test(location.pathname);
  let found = null;
  if (globalThis.__PREVIEW__) {
    if (isOn && here) found = whatIsHere() === 'signed' && inFrame !== 'locked' ? (inFrame || 'signed') : whatIsHere() || inFrame;
    fab.textContent = found === 'signed' ? '\u2713 Check signature' : '\ud83d\udd13 Decrypt';
    fab.hidden = !found;
  } else {
    fab.hidden = !(isOn && here);
  }
}

// 'locked' for something to decrypt, 'signed' for only a signature to check.
function whatIsHere() {
  const visible = (el) => el.getClientRects().length > 0;
  if (findEncryptedElements().some(visible) || showsFileAttachment()) return 'locked';
  return findSignedElements().some(visible) ? 'signed' : null;
}

// An attachment we can open, by the name the page shows for it.
function showsFileAttachment() {
  if (!/encrypted\.asc|\.(pgp|gpg)/i.test(document.body.textContent)) return false;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!/^\s*(encrypted\.asc|[^\\/\n]{1,200}\.(pgp|gpg))\s*$/i.test(node.data)) continue;
    const el = node.parentElement;
    if (!el.closest(`#${HOST_ID}, script, style, [contenteditable="true"]`) && el.getClientRects().length > 0) return true;
  }
  return false;
}

if (globalThis.__PREVIEW__ && IS_TOP) {
  setInterval(async () => {
    if (document.hidden) return;
    // Only iCloud keeps emails in frames.
    inFrame = isOn && location.hostname === 'www.icloud.com' ? (await send({ type: 'framesHave' })).found : null;
    showButton();
  }, 800);
}

// ---- Writing: encrypt and sign the message being composed ----
//
// Gmail's compose window is a contenteditable box. The button appears while one
// has focus (or had it last). Recipients are read from the address chips when
// they can be found, and the dialog always lets you edit the list, so a Gmail
// layout change never blocks you.
const BODY_SELECTOR = '[contenteditable="true"][role="textbox"]';
const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
let lastBody = null;

document.addEventListener('focusin', (e) => {
  const body = e.target instanceof Element ? e.target.closest(BODY_SELECTOR) : null;
  if (body && !body.closest(`#${HOST_ID}`)) lastBody = body;
}, true);

// Each draft gets its own button under the message, so it is clear which one it
// changes. It is our own element beside Gmail's box, never inside it, so it can't
// end up in the email. The floating button only appears if that one can't be seen.
const COMPOSE_ATTR = 'data-gpgmail-compose';
const composeButtons = new Map(); // message box -> the element holding its button

function composeButton(body) {
  const holder = document.createElement('div');
  holder.setAttribute(COMPOSE_ATTR, '');
  holder.style.cssText = 'position:sticky;bottom:0;z-index:1;display:flex;justify-content:flex-end;padding:4px 0;';
  const root = holder.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    button { font: 600 13px -apple-system, system-ui, sans-serif; color: #fff; background: #1a73e8;
      border: 0; border-radius: 16px; padding: 6px 14px; cursor: pointer; }
    button:hover { background: #1765cc; }
    button[disabled] { opacity: .6; cursor: progress; }
  </style><button type="button">🔒 Encrypt / Sign</button>`;
  const button = root.querySelector('button');
  button.addEventListener('click', () => {
    button.disabled = true;
    protectCompose(body)
      .catch((err) => showMessage('Something went wrong', err.message))
      .finally(() => { button.disabled = false; });
  });
  return holder;
}

function syncComposeButtons() {
  // The signature editor in Gmail's settings is the same kind of box.
  const wanted = isOn && !location.hash.startsWith('#settings');
  for (const [body, holder] of composeButtons) {
    if (wanted && body.isConnected) continue;
    holder.remove();
    composeButtons.delete(body);
  }
  if (wanted) {
    for (const body of document.querySelectorAll(BODY_SELECTOR)) {
      if (body.parentElement.closest('[contenteditable="true"]')) continue;
      let holder = composeButtons.get(body);
      if (!holder) composeButtons.set(body, holder = composeButton(body));
      if (holder.parentNode !== body.parentNode) body.after(holder);
    }
  }
  if (lastBody && !lastBody.isConnected) lastBody = null;
  composeFab.hidden = !(wanted && lastBody && lastBody.offsetParent !== null
    && !composeButtons.get(lastBody)?.getClientRects().length);
}

if (globalThis.__COMPOSE__ && IS_GMAIL) {
  setInterval(syncComposeButtons, 800);
} else {
  composeFab.remove();
}

// The part of the page that belongs to one draft: as far up from the message box
// as we can go without taking in another draft, a received email or the inbox.
// Gmail's To field is 15 steps above the box, and the compose window 23.
function composeRoot(body) {
  let root = body;
  for (let el = body.parentElement, depth = 0; el && el !== document.body && depth < 40; el = el.parentElement, depth++) {
    if (el.querySelectorAll(BODY_SELECTOR).length > 1 || el.matches('[role="main"]')
      || el.querySelector('[data-message-id], [role="main"]')) break;
    root = el;
    if (el.matches('[role="dialog"]')) break;
  }
  return root;
}

function detectRecipients(body) {
  const found = new Set();
  const nodes = composeRoot(body).querySelectorAll('[email], [data-hovercard-id], input[name="to"], input[name="cc"], input[name="bcc"]');
  for (const node of nodes) {
    if (body.contains(node)) continue; // people mentioned in the message
    for (const value of [node.getAttribute('email'), node.getAttribute('data-hovercard-id'), node.value]) {
      if (value) for (const m of value.matchAll(EMAIL_RE)) found.add(m[0].toLowerCase());
    }
  }
  return [...found];
}

// What would not be protected. Gmail marks each attached file with both of these;
// the label is in English.
function hasAttachments(body) {
  return Boolean(composeRoot(body).querySelector('input[name="attach"], [aria-label^="Attachment:"]'));
}

// A reply's quoted text can be folded away outside the box, and still be sent.
// Gmail's label here is in English.
function hasFoldedQuote(body) {
  const fold = '[aria-label="Show trimmed content"], [data-tooltip="Show trimmed content"]';
  return [...composeRoot(body).querySelectorAll(fold)].some((el) => el.getClientRects().length > 0);
}

// Replaces the whole message with `text`, the way typing would, so Gmail's
// editor notices the change.
function setBodyText(body, text) {
  body.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(body);
  selection.removeAllRanges();
  selection.addRange(range);
  // One <div> per line, the way Gmail structures its own lines, so no stray
  // blank lines end up inside the armored text.
  const html = text.split('\n').map((line) => {
    const div = document.createElement('div');
    if (line) div.textContent = line;
    else div.appendChild(document.createElement('br'));
    return div.outerHTML;
  }).join('');
  if (!document.execCommand('insertHTML', false, html)) {
    const divs = html ? [...new DOMParser().parseFromString(html, 'text/html').body.children] : [];
    body.replaceChildren(...divs);
    body.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }
}

const MAX_FILE_BYTES = 25 * 1024 * 1024; // Gmail's attachment limit
// Chromium caps messages to the background at 64 MB, and base64 adds a third.
const MAX_CHROMIUM_FILE_BYTES = 45 * 1024 * 1024;
const HIDDEN_SUBJECT = 'Encrypted message';
const ALREADY_HIDDEN = /^(?:(?:re|fwd?):\s*)*Encrypted message$/i;

function findSubjectInput(body) {
  return composeRoot(body).querySelector('input[name="subjectbox"]');
}

function setSubject(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

// Offers to look up each missing key, showing what was found before saving it.
async function findMissingKeys(emails) {
  let saved = 0;
  for (const email of emails) {
    const res = await send({ type: 'findKey', email });
    const key = res.keys?.find((k) => !k.conflict && !k.saved);
    if (!key) {
      const why = res.error?.message || `No key found for ${email}. You can search again or paste their key in settings.`;
      if (await confirm('No key saved', why, 'Open settings')) await send({ type: 'openOptions' });
      return;
    }
    const detail = `${key.userIDs.join(', ')}. Fingerprint: ${key.fingerprint.replace(/(.{4})/g, '$1 ').trim()}. Found in ${res.source}. Check the fingerprint with them before you rely on it.`;
    if (!await confirm(`Save this key for ${email}?`, detail, 'Save key')) return;
    const added = await send({ type: 'addPublicKeys', armored: key.armored });
    if (added.error) return showMessage('Could not save the key', added.error.message);
    saved++;
  }
  if (saved) await showMessage('Key saved', 'Click Encrypt / Sign again.');
}

async function showProtectError(error) {
  if (globalThis.__PREVIEW__ && error.code === 'MISSING_KEYS') {
    const who = error.missing.join(', ');
    if (await confirm('No public key saved', `There is no saved key for ${who}. Search their domain and keys.openpgp.org?`, 'Find key')) await findMissingKeys(error.missing);
    return;
  }
  if (error.code === 'MISSING_KEYS' || error.code === 'NO_KEY') {
    const detail = error.code === 'NO_KEY'
      ? 'Add your private key in GPG for Gmail settings first.'
      : `${error.message}. Add their public keys in GPG for Gmail settings.`;
    if (await confirm('Cannot continue', detail, 'Open settings')) await send({ type: 'openOptions' });
  } else {
    await showMessage('Could not protect the message', error.message);
  }
}

async function protectCompose(body) {
  if (!body || !body.isConnected) {
    await showMessage('No message open', 'Click inside the message you are writing, then try again.');
    return;
  }
  if (hasFoldedQuote(body)) {
    await showMessage('Show the quoted text first', 'This reply has quoted text folded away, which would be sent unprotected. Click the three dots under your message, then click Encrypt / Sign again.');
    return;
  }
  const text = body.innerText.replace(/\u00a0/g, ' ').trim();
  const subjectInput = globalThis.__PREVIEW__ ? findSubjectInput(body) : null;
  const subject = subjectInput ? subjectInput.value.trim() : '';
  const exposed = Boolean(subject) && !ALREADY_HIDDEN.test(subject);
  // A reply keeps its subject, since changing it can split the thread. Gmail
  // hides the subject box on most replies.
  const isReply = exposed && (/^re:/i.test(subject) || subjectInput.getClientRects().length === 0);
  const hasSubject = exposed && !isReply;
  const warnings = [
    isReply && 'This is a reply, so its subject is not hidden.',
    hasAttachments(body) && 'Attached files are sent as they are: not encrypted or signed.',
    body.querySelector('img') && 'Pictures in the message will be removed.',
  ].filter(Boolean);
  const choice = await askComposeOptions(detectRecipients(body), hasSubject, warnings);
  if (!choice) return;
  if (choice.mode.startsWith('files')) {
    await encryptFiles(choice);
    return;
  }
  if (!text) {
    await showMessage('Nothing to protect', 'Write your message first, then click Encrypt / Sign.');
    return;
  }
  composeFab.disabled = true;
  try {
    // The real subject travels inside the encrypted text; Gmail's own subject
    // line is replaced so it isn't sent in the clear.
    const payload = choice.hideSubject ? `Subject: ${subject}\n\n${text}` : text;
    const state = {};
    const res = await requestWithPassphrase(state, (passphrase) => (choice.mode === 'sign'
      ? { type: 'sign', text: payload, passphrase }
      : { type: 'encrypt', text: payload, recipients: choice.recipients, sign: choice.mode === 'encrypt-sign', passphrase }));
    if (res === null) return;
    if (res.error) {
      await showProtectError(res.error);
      return;
    }
    setBodyText(body, res.armored);
    if (!body.innerText.includes('-----BEGIN PGP')) {
      await showMessage('Could not write to the message', 'Gmail did not accept the text. Try Gmail\u2019s plain text mode (\u22ee menu in the compose window) and click again.');
      return;
    }
    if (choice.hideSubject) {
      setSubject(subjectInput, HIDDEN_SUBJECT);
      // Gmail may have redrawn the box while we waited for the passphrase.
      if (!subjectInput.isConnected || subjectInput.value !== HIDDEN_SUBJECT) {
        await showMessage('The subject is not hidden', 'Gmail did not take the new subject. Change it yourself before you send. The real one is already inside the encrypted message.');
      }
    }
  } finally {
    composeFab.disabled = false;
  }
}

// Encrypts each chosen file and saves "<name>.pgp" to Downloads, ready to attach.
// If it stops partway, it says which files were saved and which weren't.
async function encryptFiles({ mode, recipients, files }) {
  composeFab.disabled = true;
  try {
    const state = {};
    const saved = [];
    const skipped = [];
    let savedBytes = 0;
    let stopped = null; // { error } if a file failed, {} if the passphrase prompt was cancelled
    let next = 0;
    for (; next < files.length; next++) {
      const file = files[next];
      if (file.size > MAX_FILE_BYTES) { skipped.push(`${file.name} (over 25 MB)`); continue; }
      try {
        const data = await readBase64(file);
        const res = await requestWithPassphrase(state, (passphrase) => ({
          type: 'encryptFile', name: file.name, data, recipients, sign: mode === 'files-sign', passphrase,
        }));
        if (res === null) stopped = {};
        else if (res.error) stopped = { error: res.error };
        else {
          saveBytes(res.name, res.data);
          saved.push(res.name);
          savedBytes += fromBase64(res.data).length;
        }
      } catch (err) {
        stopped = { error: { message: err.message } };
      }
      if (stopped) break;
    }
    // With nothing saved, the usual messages say it best.
    if (stopped && !saved.length) {
      if (stopped.error) await showProtectError(stopped.error);
      return;
    }
    const lines = [];
    if (saved.length) lines.push(`Saved to your Downloads folder: ${saved.join(', ')}. Attach these to your email instead of the originals.`);
    if (stopped) lines.push(`Not encrypted: ${files.slice(next).map((f) => f.name).join(', ')}.${stopped.error ? ` ${stopped.error.message}` : ''}`);
    if (skipped.length) lines.push(`Skipped: ${skipped.join(', ')}.`);
    // Gmail's limit covers everything attached to one email.
    if (savedBytes > MAX_FILE_BYTES) lines.push('Together they are over 25 MB, so Gmail will send a Google Drive link instead of attaching them all.');
    const title = !saved.length ? 'Nothing encrypted' : stopped ? 'Not all files were encrypted' : 'Files encrypted';
    await showMessage(title, lines.join(' '));
  } finally {
    composeFab.disabled = false;
  }
}

function askComposeOptions(detected, hasSubject, warnings) {
  return openDialog((dialog, close) => {
    addHeading(dialog, 'Encrypt / Sign', 'Protects what you wrote, or saves encrypted copies of files for you to attach. Anything already typed in Gmail has been saved as a draft by Gmail.');
    const modeLabel = document.createElement('label');
    modeLabel.textContent = 'Action';
    const mode = document.createElement('select');
    for (const [value, name] of [
      ['encrypt-sign', 'Encrypt and sign'], ['encrypt', 'Encrypt only'], ['sign', 'Sign only'],
      ['files-sign', 'Encrypt files and sign'], ['files', 'Encrypt files only'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = name;
      mode.appendChild(option);
    }
    modeLabel.appendChild(mode);

    const toLabel = document.createElement('label');
    toLabel.textContent = 'Recipients (email addresses, comma separated)';
    const to = document.createElement('input');
    to.type = 'text';
    to.value = detected.join(', ');
    to.placeholder = 'alice@example.com, bob@example.com';
    toLabel.appendChild(to);

    const subjectLabel = document.createElement('label');
    subjectLabel.className = 'inline';
    const subjectBox = document.createElement('input');
    subjectBox.type = 'checkbox';
    subjectBox.checked = true;
    subjectLabel.append(subjectBox, document.createTextNode(`Hide the subject (move it inside the encrypted text)`));

    const filesLabel = document.createElement('label');
    filesLabel.textContent = 'Files to encrypt (saved as .pgp files for you to attach)';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    filesLabel.appendChild(fileInput);

    const problem = document.createElement('p');
    problem.className = 'error';

    const update = () => {
      const isFiles = mode.value.startsWith('files');
      toLabel.hidden = mode.value === 'sign';
      subjectLabel.hidden = !(hasSubject && mode.value.startsWith('encrypt'));
      filesLabel.hidden = !isFiles;
    };
    mode.addEventListener('change', update);
    update();
    dialog.append(modeLabel, toLabel, subjectLabel, filesLabel);
    for (const text of warnings) {
      const warning = document.createElement('p');
      warning.className = 'error';
      warning.textContent = text;
      dialog.appendChild(warning);
    }
    dialog.appendChild(problem);

    const go = () => {
      const recipients = (to.value.match(EMAIL_RE) || []).map((e) => e.toLowerCase());
      if (mode.value !== 'sign' && recipients.length === 0) {
        problem.textContent = 'Add at least one recipient email address.';
        return;
      }
      if (mode.value.startsWith('files') && fileInput.files.length === 0) {
        problem.textContent = 'Choose at least one file.';
        return;
      }
      close({
        mode: mode.value,
        recipients,
        hideSubject: hasSubject && mode.value.startsWith('encrypt') && subjectBox.checked,
        files: [...fileInput.files],
      });
    };
    to.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    addButtons(dialog, [['Cancel', false, () => close(null)], ['Apply', true, go]]);
  });
}

// The smallest elements that each contain a whole PGP message.
function findEncryptedElements() {
  return findBlockElements(BEGIN_MARKER, END_MARKER);
}

function findSignedElements() {
  return globalThis.__PREVIEW__ ? findBlockElements(SIGNED_BEGIN, SIGNED_END) : [];
}

function findBlockElements(beginMarker, endMarker) {
  // Quick exit: most pages and frames have no PGP text at all.
  if (!document.body.textContent.includes(beginMarker)) return [];
  const all = document.body.querySelectorAll('div, pre, td, blockquote, span, p');
  const hits = [];
  for (const el of all) {
    // Leave drafts alone: skip the editor, everything in it and everything around it.
    if (el.closest(`#${HOST_ID}, [${DONE_ATTR}], [contenteditable="true"]`) || el.querySelector('[contenteditable="true"]')) continue;
    const text = el.textContent;
    if (!text.includes(beginMarker) || !text.includes(endMarker)) continue;
    // iCloud folds quoted text away. It has no line breaks to read until it's shown.
    if (!IS_GMAIL && el.getClientRects().length === 0) continue;
    hits.push(el);
  }
  // Drop any element that has a smaller hit inside it.
  return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
}

async function decryptPage() {
  const elements = findEncryptedElements();
  const attachments = findMimeAttachments();
  frameQueue.length = 0;
  const inFrames = !IS_GMAIL && (await send({ type: 'askFrames' })).found;
  const seeMore = IS_GMAIL ? '' : IS_OUTLOOK || IS_YAHOO ? ' If part of the email is folded away, open it first.'
    : ' If part of the email is folded away, click See More first.';
  const state = { showsMime: !IS_GMAIL && showsMimeAttachment(), checked: [] };
  const signed = findSignedElements();
  if (elements.length === 0 && signed.length === 0 && attachments.length === 0 && !inFrames && !state.showsMime) {
    if (globalThis.__PREVIEW__ && showsFileAttachment()) {
      if (await confirm('One more step', 'Click the attached file in the email to download it, then choose the downloaded file here.',
        'Choose file\u2026')) await decryptFileFlow(state);
      return;
    }
    const choose = await confirm('Nothing to decrypt',
      `No PGP message found on this page.${seeMore} If the email came with an attachment called encrypted.asc${globalThis.__COMPOSE__ ? ' or a .pgp file' : ''}, download it and choose it here.`,
      'Choose file\u2026');
    if (choose) await decryptFileFlow(state);
    return;
  }
  try {
    await decryptFound(elements, signed, attachments, inFrames, state);
  } finally {
    // Also after a cancel: whatever was already decrypted gets its result.
    if (globalThis.__SIGNATURES__ && state.checked.length) await showSignatures(state.checked);
  }
}

async function decryptFound(elements, signed, attachments, inFrames, state) {
  for (const el of elements) {
    const results = await decryptBlocks(extractPGP(el.innerText), state);
    if (!results) return;
    render(el, results);
  }
  for (const el of signed) {
    if (el.isConnected) renderSigned(el, await checkSigned(extractSigned(el.innerText), state));
  }
  if (inFrames && !(await decryptFrames(state))) return;
  for (const attachment of attachments) {
    if (!(await decryptAttachment(attachment, state))) return;
  }
  // iCloud doesn't put an attachment's address on the page, so people download it.
  if (state.showsMime) {
    const choose = await confirm('One more step',
      'This email is sealed inside its encrypted.asc attachment. Click encrypted.asc in the email to download it, then choose the downloaded file here.',
      'Choose file\u2026');
    if (choose) await decryptFileFlow(state);
  }
}

// Returns null if the user cancelled or has no key yet.
async function decryptBlocks(blocks, state) {
  const results = [];
  for (const armored of blocks) {
    const res = await requestWithPassphrase(state, (passphrase) => ({ type: 'decrypt', armored, passphrase }));
    if (res === null) return null;
    if (res.error && res.error.code === 'NO_KEY') {
      if (await confirm('No key yet', 'Add your private key in GPG for Gmail settings first.', 'Open settings')) {
        await send({ type: 'openOptions' });
      }
      return null;
    }
    if (globalThis.__SIGNATURES__ && res.signature) state.checked.push(res);
    results.push(res);
  }
  return results;
}

// One entry for each decrypted message, told apart by how its text starts.
function showSignatures(results) {
  return openDialog((dialog, close) => {
    dialog.classList.add('wide');
    const h = document.createElement('h2');
    h.textContent = 'Signature check';
    dialog.appendChild(h);
    for (const { plaintext, signature } of results) {
      if (results.length > 1) {
        const which = document.createElement('p');
        which.className = 'meta';
        const start = plaintext.trim().replace(/\s+/g, ' ');
        which.textContent = `Message starting \u201c${start.slice(0, 60)}${start.length > 60 ? '\u2026' : ''}\u201d`;
        dialog.appendChild(which);
      }
      dialog.appendChild(signatureLine(signature));
    }
    if (results.some((r) => r.signature.status === 'valid')) {
      const p = document.createElement('p');
      p.className = 'from-note';
      p.textContent = 'Check that the signer is who you expected. It is not compared with the sender your mail app shows.';
      dialog.appendChild(p);
    }
    addButtons(dialog, [['Close', true, () => close(true)]]);
  });
}

function signatureLine(signature) {
  const { tone, text } = describeSignature(signature);
  const p = document.createElement('p');
  p.className = `sig-${tone}`;
  p.textContent = text;
  return p;
}

async function checkSigned(blocks, state) {
  const results = [];
  for (const armored of blocks) {
    const res = await send({ type: 'verify', armored });
    if (res.signature) state.checked.push(res);
    results.push(res);
  }
  return results;
}

// ---- Emails in frames (iCloud) ----
//
// The main page asks, every frame that has PGP messages answers through the
// background, and the main page sends each one its results. Extension messages
// carry all of it, so the web page can't see or fake any of it.
const frameQueue = []; // main page: answers not decrypted yet
let frameElements = []; // frame: the elements its last answer was about
let frameSigned = [];

async function decryptFrames(state) {
  // The first frame's answer can arrive just after we hear that there is one,
  // and a conversation can have several.
  await new Promise((resolve) => setTimeout(resolve, 200));
  for (let next = frameQueue.shift(); next; next = frameQueue.shift()) {
    if (next.mime) state.showsMime = true;
    if (next.messages.length === 0 && !next.signed?.length) continue;
    const results = [];
    for (const blocks of next.messages) {
      const res = await decryptBlocks(blocks, state);
      if (!res) return false;
      results.push(res);
    }
    const signed = [];
    for (const blocks of next.signed || []) signed.push(await checkSigned(blocks, state));
    await send({ type: 'frameResults', frameId: next.frameId, results, ...(signed.length && { signed }) });
  }
  return true;
}

if (!IS_GMAIL) {
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== api.runtime.id) return;
    if (IS_TOP) {
      if (message.type === 'frameMessages') frameQueue.push(message);
    } else if (message.type === 'findMessages') {
      frameElements = findEncryptedElements();
      const mime = showsMimeAttachment();
      frameSigned = findSignedElements();
      if (frameElements.length === 0 && frameSigned.length === 0 && !mime) return; // stay silent, so another frame's answer counts
      const signed = frameSigned.map((el) => extractSigned(el.innerText));
      send({ type: 'frameMessages', messages: frameElements.map((el) => extractPGP(el.innerText)), mime, ...(signed.length && { signed }) });
      sendResponse(true);
    } else if (message.type === 'showResults') {
      frameElements.forEach((el, i) => { if (el.isConnected && message.results[i]) render(el, message.results[i]); });
      frameElements = [];
      frameSigned.forEach((el, i) => { if (el.isConnected && message.signed?.[i]) renderSigned(el, message.signed[i]); });
      frameSigned = [];
    } else if (globalThis.__PREVIEW__ && message.type === 'haveMessages') {
      const found = whatIsHere();
      if (found) sendResponse(found);
    }
  });
}

// ---- PGP/MIME and encrypted files ----

// Gmail stores each attachment's download link on its chip as
// "type:filename:url". PGP/MIME emails carry the whole message as encrypted.asc.
function findMimeAttachments() {
  const seen = new Set();
  const found = [];
  for (const el of document.querySelectorAll('[download_url]')) {
    const m = /^([^:]+):([^:]+):(https:\/\/mail\.google\.com\/.+)$/.exec(el.getAttribute('download_url') || '');
    if (m && /^encrypted\.asc$/i.test(m[2]) && !seen.has(m[3])) {
      seen.add(m[3]);
      found.push({ name: m[2], url: m[3] });
    }
  }
  return found.length ? found : findMimeLinks();
}

// That attribute is there for dragging files out of the browser, which only
// Chromium supports. Without it, use the link that opens the attachment.
function findMimeLinks() {
  const found = new Map();
  const idOf = (a) => new URL(a.href).searchParams.get('attid');
  for (const link of document.querySelectorAll('a[href*="view=att"]')) {
    const url = new URL(link.href);
    const id = idOf(link);
    if (url.origin !== 'https://mail.google.com' || !id) continue;
    // The name can be beside the link. Look around it, but not as far as the next attachment.
    for (let el = link; el && el !== document.body; el = el.parentElement) {
      if ([...el.querySelectorAll('a[href*="view=att"]')].some((other) => idOf(other) !== id)) break;
      if (!/encrypted\.asc/i.test(el.textContent)) continue; // the page's words can run together
      url.searchParams.set('disp', 'attd'); // the file itself, not a preview
      found.set(`${url.searchParams.get('permmsgid') || url.searchParams.get('th')} ${id}`, { name: 'encrypted.asc', url: url.href });
      break;
    }
  }
  return [...found.values()];
}

// iCloud only shows an attachment's name, as text.
function showsMimeAttachment() {
  if (!/encrypted\.asc/i.test(document.body.textContent)) return false;
  return [...document.body.querySelectorAll('*')].some((el) => /^\s*encrypted\.asc\s*$/i.test(el.textContent)
    && !el.closest(`#${HOST_ID}, script, style`) && el.getClientRects().length > 0);
}

async function decryptAttachment(attachment, state) {
  let data;
  try {
    const res = await fetch(attachment.url, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await readBase64(await res.blob()); // Firefox won't let us read res.arrayBuffer()
  } catch (err) {
    const choose = await confirm('Could not fetch the attachment',
      `GPG for Gmail could not download ${attachment.name} from Gmail by itself (${err.message}). Download it yourself and choose the file instead.`,
      'Choose file\u2026');
    if (choose) await decryptFileFlow(state);
    return true;
  }
  return decryptData(data, attachment.name, state);
}

async function decryptFileFlow(state) {
  const file = await askForFile();
  if (!file) return;
  if (globalThis.__STORE__ && file.size > MAX_CHROMIUM_FILE_BYTES) {
    await showMessage('File too large', 'This browser can only decrypt files up to 45 MB.');
    return;
  }
  await decryptData(await readBase64(file), file.name, state);
}

// Returns false only if the user cancelled the passphrase prompt.
async function decryptData(data, name, state) {
  const res = await requestWithPassphrase(state, (passphrase) => ({ type: 'decryptAny', data, name, passphrase }));
  if (res === null) return false;
  if (res.error) {
    if (res.error.code === 'NO_KEY') {
      if (await confirm('No key yet', 'Add your private key in GPG for Gmail settings first.', 'Open settings')) {
        await send({ type: 'openOptions' });
      }
    } else {
      await showMessage('Could not decrypt', res.error.message);
    }
    return true;
  }
  if (res.kind === 'mime') {
    await showDecryptedMessage(res);
  } else {
    saveBytes(res.name, res.data);
    const note = globalThis.__SIGNATURES__ && res.signature ? ` ${describeSignature(res.signature).text}` : '';
    await showMessage('File decrypted', `Saved ${res.name} to your Downloads folder.${note}`);
  }
  return true;
}

// Sends a request, asking for the passphrase (and again if it was wrong) as needed.
// `state.passphrase` is remembered between calls. Returns null if cancelled.
async function requestWithPassphrase(state, build) {
  let res = await send(build(state.passphrase));
  while (res.error && (res.error.code === 'NEED_PASSPHRASE' || res.error.code === 'BAD_PASSPHRASE')) {
    state.passphrase = await askPassphrase(res.error.code === 'BAD_PASSPHRASE');
    if (state.passphrase === null) { state.passphrase = undefined; return null; }
    res = await send(build(state.passphrase));
  }
  return res;
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Saves bytes to the Downloads folder. The file must never open as a page: its
// address belongs to the email site, so a web page sent as an attachment could
// act as that site. Hence no real file type, and a link that is never added to
// the document, where the site could catch the click and open it (Gmail opened
// attachments in a tab until this was changed).
function saveBytes(name, base64) {
  const url = URL.createObjectURL(new Blob([fromBase64(base64)], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function showDecryptedMessage({ message, signature }) {
  return openDialog((dialog, close) => {
    dialog.classList.add('wide');
    const h = document.createElement('h2');
    h.textContent = message.subject || '(no subject)';
    dialog.appendChild(h);
    const meta = document.createElement('p');
    meta.className = 'meta';
    meta.textContent = [
      message.from && `From: ${message.from}`,
      message.to.length && `To: ${message.to.join(', ')}`,
      message.cc.length && `Cc: ${message.cc.join(', ')}`,
      message.date && `Date: ${message.date}`,
    ].filter(Boolean).join('\n');
    dialog.appendChild(meta);
    if (message.from) {
      const p = document.createElement('p');
      p.className = 'from-note';
      p.textContent = 'Whoever wrote this email also wrote the From line above, so it doesn\u2019t prove who sent it.';
      dialog.appendChild(p);
    }
    if (globalThis.__SIGNATURES__ && signature) dialog.appendChild(signatureLine(signature));
    const body = document.createElement('pre');
    body.className = 'body';
    // Always plain text: a message can't run scripts or load images here.
    body.textContent = message.text || (message.html ? htmlToText(message.html) : '') || '(empty message)';
    dialog.appendChild(body);
    for (const att of message.attachments) {
      const row = document.createElement('div');
      row.className = 'att';
      const label = document.createElement('span');
      label.textContent = `${att.filename} (${Math.ceil(fromBase64(att.data).length / 1024)} KB)`;
      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Save';
      save.addEventListener('click', () => saveBytes(att.filename, att.data));
      row.append(label, save);
      dialog.appendChild(row);
    }
    addButtons(dialog, [['Close', true, () => close(true)]]);
  });
}

function askForFile() {
  return openDialog((dialog, close) => {
    addHeading(dialog, 'Decrypt a file',
      globalThis.__PREVIEW__
        ? 'Choose an encrypted file (.pgp, .gpg or .asc), such as the encrypted.asc attachment of a PGP/MIME email.'
        : 'Choose the encrypted.asc file you downloaded from the email.');
    const input = document.createElement('input');
    input.type = 'file';
    input.style.marginBottom = '14px';
    dialog.appendChild(input);
    addButtons(dialog, [['Cancel', false, () => close(null)], ['Decrypt', true, () => { if (input.files[0]) close(input.files[0]); }]]);
  });
}

// Swaps each PGP block for its result, leaving the rest of the email (greeting,
// signature, quoted text) where it was.
function renderSigned(el, results) {
  render(el, results, signedBox, SIGNED_BEGIN, SIGNED_END);
}

function render(el, results, box = resultBox, beginMarker = BEGIN_MARKER, endMarker = END_MARKER) {
  const ranges = findBlockRanges(el, beginMarker, endMarker);
  if (ranges.length !== results.length) {
    // Couldn't line the blocks up with the page text; show all results instead.
    el.replaceChildren(...results.map(box));
    return;
  }
  for (let i = ranges.length - 1; i >= 0; i--) {
    ranges[i].deleteContents();
    ranges[i].insertNode(box(results[i]));
  }
}

// DOM ranges covering "-----BEGIN PGP MESSAGE-----" through
// "-----END PGP MESSAGE-----", even when Gmail splits a block across many
// text nodes and elements.
function findBlockRanges(el, beginMarker, endMarker) {
  const nodes = [];
  let text = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n, start: text.length });
    text += n.data;
  }
  const locate = (offset) => {
    let i = nodes.length - 1;
    while (i > 0 && nodes[i].start > offset) i--;
    return [nodes[i].node, offset - nodes[i].start];
  };
  const ranges = [];
  let from = 0;
  for (;;) {
    const begin = text.indexOf(beginMarker, from);
    if (begin === -1) break;
    const end = text.indexOf(endMarker, begin);
    if (end === -1) break;
    from = end + endMarker.length;
    const range = document.createRange();
    range.setStart(...locate(begin));
    // locate() on the last character, then step past it, so the end stays in
    // the same text node as the marker.
    const [endNode, endOffset] = locate(from - 1);
    range.setEnd(endNode, endOffset + 1);
    ranges.push(range);
  }
  return ranges;
}

// Plaintext is shown as text, never as HTML, so a message can't inject
// scripts or markup into Gmail.
function resultBox(res) {
  const box = document.createElement('div');
  box.setAttribute(DONE_ATTR, '');
  const warn = globalThis.__SIGNATURES__ && isBadSignature(res.signature);
  const color = res.error || warn ? '#c5221f' : '#1e8e3e';
  box.style.cssText = `border-left:3px solid ${color};padding:4px 0 4px 12px;margin:4px 0;`;
  const label = document.createElement('div');
  label.style.cssText = `font:600 12px system-ui,sans-serif;margin-bottom:6px;color:${color}`;
  label.textContent = res.error ? `Could not decrypt: ${res.error.message}`
    : `Decrypted with GPG for Gmail${warn ? '. WARNING: do not trust its signature.' : ''}`;
  box.appendChild(label);
  if (!res.error) {
    const pre = document.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;word-wrap:break-word;font:inherit;margin:0;';
    const { subject, body } = globalThis.__PREVIEW__ ? splitSubject(res.plaintext) : { body: res.plaintext };
    if (subject) {
      const heading = document.createElement('div');
      heading.style.cssText = 'font:600 16px system-ui,sans-serif;margin-bottom:8px;';
      heading.textContent = `Subject: ${subject}`;
      box.appendChild(heading);
    }
    pre.textContent = body;
    box.appendChild(pre);
  }
  return box;
}

// Signed text is shown in place of the block. Like decrypted text, it carries a
// warning for a bad signature but never claims a good one, because an email
// could be written to look the same. The Signature check dialog says who signed.
function signedBox(res) {
  const warn = isBadSignature(res.signature);
  const color = res.error || warn ? '#c5221f' : '#5f6368';
  const box = document.createElement('div');
  box.setAttribute(DONE_ATTR, '');
  box.style.cssText = `border-left:3px solid ${color};padding:4px 0 4px 12px;margin:4px 0;`;
  const label = document.createElement('div');
  label.style.cssText = `font:600 12px system-ui,sans-serif;margin-bottom:6px;color:${color}`;
  label.textContent = res.error ? `Could not check the signature: ${res.error.message}`
    : `Signed text, opened with GPG for Gmail${warn ? '. WARNING: do not trust its signature' : ''}. Only the text in this box is covered.${res.signature.status === 'invalid' ? ' The email may have been changed, or reformatted on the way.' : ''}`;
  box.appendChild(label);
  if (!res.error) {
    const pre = document.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;word-wrap:break-word;font:inherit;margin:0;';
    pre.textContent = res.plaintext;
    box.appendChild(pre);
  }
  return box;
}

function openDialog(buildBody) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    backdrop.appendChild(dialog);
    const close = (value) => { backdrop.remove(); resolve(value); };
    buildBody(dialog, close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(null); });
    backdrop.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
    shadow.appendChild(backdrop);
    (dialog.querySelector('input') || dialog.querySelector('button.primary')).focus();
  });
}

function addHeading(dialog, title, body) {
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = body;
  dialog.append(h, p);
}

function addButtons(dialog, buttons) {
  const row = document.createElement('div');
  row.className = 'buttons';
  for (const [text, primary, onClick] of buttons) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (primary) b.className = 'primary';
    b.addEventListener('click', onClick);
    row.appendChild(b);
  }
  dialog.appendChild(row);
}

function showMessage(title, body) {
  return openDialog((dialog, close) => {
    addHeading(dialog, title, body);
    addButtons(dialog, [['OK', true, () => close(true)]]);
  });
}

function confirm(title, body, okText) {
  return openDialog((dialog, close) => {
    addHeading(dialog, title, body);
    addButtons(dialog, [['Cancel', false, () => close(false)], [okText, true, () => close(true)]]);
  }).then(Boolean);
}

function askPassphrase(wasWrong) {
  return openDialog((dialog, close) => {
    addHeading(dialog, wasWrong ? 'Wrong passphrase' : 'Passphrase needed',
      wasWrong ? 'That passphrase did not unlock your key. Try again.' : 'Enter the passphrase for your private key.');
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value); });
    dialog.appendChild(input);
    addButtons(dialog, [['Cancel', false, () => close(null)], ['Unlock', true, () => close(input.value)]]);
  });
}
