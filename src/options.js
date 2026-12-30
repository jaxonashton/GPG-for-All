import { api, send } from './browser-api.js';
import { askBeforeSearch, requestConsent } from './consent.js';
import { fromBase64, toBase64 } from './bytes.js';
import { htmlToText } from './message-text.js';
import { describeSignature } from './signature-text.js';

const $ = (id) => document.getElementById(id);
const status = $('status');

function showStatus(text, isError) {
  status.textContent = text;
  status.className = isError ? 'error' : 'ok';
}

function showKey(res) {
  const info = $('current');
  if (globalThis.__PREVIEW__) showKeyExtras(res);
  $('importbox').open = !res.key;
  if (!res.key) {
    info.textContent = 'No key saved.';
    $('remove').hidden = true;
    return;
  }
  info.textContent =
    `Saved key: ${res.key.userIDs.join(', ') || '(no user ID)'}\n` +
    `Fingerprint: ${res.key.fingerprint.replace(/(.{4})/g, '$1 ').trim()}\n` +
    (res.key.protected
      ? (res.passphraseSaved ? 'Passphrase: saved' : 'Passphrase: asked for when you decrypt')
      : 'This key has no passphrase.');
  $('remove').hidden = false;
}

async function refresh() {
  const res = await send({ type: 'getKeyInfo' });
  if (res.error) showStatus(res.error.message, true);
  else showKey(res);
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showStatus('Checking key…');
  const request = {
    type: 'saveKey',
    privateKey: $('key').value.trim(),
    passphrase: $('passphrase').value,
    rememberPassphrase: $('remember').checked,
  };
  let res = await send(request);
  if (globalThis.__PREVIEW__ && res.error?.code === 'REPLACE_KEY') {
    if (!window.confirm('Replace the key saved here? Without a backup of the old key, mail encrypted to it can never be opened. Choose Cancel to back it up first.')) {
      showStatus('Not saved. Your old key is still here.');
      return;
    }
    res = await send({ ...request, replace: true });
  }
  if (res.error) {
    showStatus(`Not saved: ${res.error.message}`, true);
    return;
  }
  $('form').reset();
  showStatus('Key saved.');
  showKey(res);
});

let publicKey = '';

function showKeyExtras(res) {
  publicKey = res.publicKey || '';
  $('createform').hidden = Boolean(res.key);
  $('copypublic').hidden = !res.key;
  $('copyhint').hidden = !res.key;
  $('unbacked').hidden = !res.unbacked;
  $('publish').hidden = $('publishhint').hidden = !res.key || res.unbacked;
  $('keyfileform').hidden = !res.key;
  // Files fetched for an earlier key mustn't stay on offer.
  if (shownKey !== (res.key?.fingerprint || '')) {
    $('keyfiles').replaceChildren();
    $('keyfilestatus').textContent = '';
    $('publishstatus').textContent = '';
  }
  shownKey = res.key?.fingerprint || '';
}

let shownKey = '';

function setUpKeyFiles() {
  const say = (text, isError) => { $('keyfilestatus').textContent = text; $('keyfilestatus').className = isError ? 'error' : 'ok'; };
  const link = (text, name, contents) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([contents], { type: 'application/pgp-keys' }));
    a.download = name;
    a.textContent = text;
    a.style.display = 'block';
    return a;
  };
  $('keyfileform').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('keyfiles').replaceChildren();
    say('Checking your passphrase\u2026');
    const res = await send({ type: 'exportKey', passphrase: $('keyfilepass').value });
    if (res.error) return say(res.error.message, true);
    e.target.reset();
    const id = res.fingerprint.slice(-16);
    const keyLink = link('Save my key file', `gpg-key-${id}.asc`, res.privateKey);
    keyLink.addEventListener('click', () => { $('havebackup').hidden = false; });
    $('keyfiles').append(keyLink, link('Save my revocation certificate', `gpg-revoke-${id}.asc`, res.revocationCertificate));
    say('Save both files, and keep the certificate somewhere else than the key.');
  });
  $('keyfile').addEventListener('change', async () => {
    const file = $('keyfile').files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) return showStatus('That file is too big to be a key.', true);
    $('key').value = await file.text();
  });
}

function setUpPublish() {
  const say = (text, isError) => { $('publishstatus').textContent = text; $('publishstatus').className = isError ? 'error' : 'ok'; };
  $('publish').addEventListener('click', async () => {
    // Nothing may come before this: Firefox only asks straight after a click.
    if (!(await requestConsent())) return say('Not published: Firefox wasn\'t allowed to send your name and address.', true);
    if (!window.confirm('Publish your public key to keys.openpgp.org? Once you confirm by email, anyone can find your key and the name on it by your email address. This is hard to take back.')) return;
    $('publish').disabled = true;
    say('Publishing\u2026');
    const res = await send({ type: 'publishKey' });
    $('publish').disabled = false;
    if (res.error) return say(res.error.message, true);
    say([
      res.sent.length && `Check ${res.sent.join(', ')} for an email from keys.openpgp.org, and open its link to finish.`,
      res.published.length && `Already listed for ${res.published.join(', ')}.`,
    ].filter(Boolean).join(' '));
  });
}

function setUpCreate() {
  const say = (text, isError) => { $('createstatus').textContent = text; $('createstatus').className = isError ? 'error' : 'ok'; };
  $('createform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const passphrase = $('newpass').value;
    if (passphrase !== $('newpassagain').value) return say('The two passphrases are different.', true);
    say('Creating your key\u2026');
    const res = await send({ type: 'createKey', name: $('newname').value, email: $('newemail').value, passphrase, rememberPassphrase: $('newremember').checked });
    if (res.error) return say(res.error.message, true);
    e.target.reset();
    say('Your key is ready. Back it up before you use it.');
    showKey(res);
  });
  $('copypublic').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(publicKey);
      say('Public key copied.');
    } catch {
      say('Could not copy the key.', true);
    }
  });
  $('gobackup').addEventListener('click', () => {
    $('keyfileform').scrollIntoView();
    $('keyfilepass').focus();
  });
  // Only the person can tell that the file really arrived.
  $('havebackup').addEventListener('click', async () => {
    const res = await send({ type: 'backedUp' });
    if (res.error) return say(res.error.message, true);
    say('');
    showKey(res);
  });
}

$('remove').addEventListener('click', async () => {
  if (globalThis.__PREVIEW__ && !window.confirm($('unbacked').hidden
    ? 'Remove the saved key? Without a backup, mail encrypted to it can never be opened. Choose Cancel to back it up first.'
    : 'This key has no backup. Removing it erases the only copy, and mail encrypted to it can never be opened. Remove it?')) return;
  const res = await send({ type: 'removeKey' });
  if (res.error) showStatus(res.error.message, true);
  else { showStatus('Key removed.'); showKey(res); }
});

function showPubStatus(text, isError) {
  const el = $('pubstatus');
  el.textContent = text;
  el.className = isError ? 'error' : 'ok';
}

function showPublicKeys(keys) {
  const list = $('pubkeys');
  list.replaceChildren();
  if (keys.length === 0) {
    const li = document.createElement('li');
    li.textContent = 'No public keys saved yet.';
    list.appendChild(li);
    return;
  }
  for (const key of keys) {
    const li = document.createElement('li');
    li.textContent = `${key.userIDs.join(', ') || '(no user ID)'} \u2014 ${key.fingerprint.slice(-16)}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      const res = await send({ type: 'removePublicKey', fingerprint: key.fingerprint });
      if (res.error) showPubStatus(res.error.message, true);
      else showPublicKeys(res.keys);
    });
    li.appendChild(remove);
    list.appendChild(li);
  }
}

$('pubform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await send({ type: 'addPublicKeys', armored: $('pubkey').value.trim() });
  if (res.error) {
    showPubStatus(`Not added: ${res.error.message}`, true);
    return;
  }
  $('pubkey').value = '';
  const count = (n) => `${n} key${n === 1 ? '' : 's'}`;
  const done = [res.added && `Added ${count(res.added)}.`, res.updated && `Updated ${count(res.updated)}.`].filter(Boolean);
  showPubStatus(done.join(' ') || 'Already saved.');
  showPublicKeys(res.keys);
});

if (globalThis.__COMPOSE__ || globalThis.__SIGNATURES__) {
  send({ type: 'listPublicKeys' }).then((res) => { if (!res.error) showPublicKeys(res.keys); });
}

if (globalThis.__PREVIEW__) {
  $('findform').addEventListener('submit', (e) => {
    e.preventDefault();
    const email = $('findemail').value.trim();
    // Nothing may come before this: Firefox only asks straight after a click.
    requestConsent().then(async (allowed) => {
      if (allowed && await askBeforeSearch()) return findKey(email);
      $('findstatus').textContent = 'Not searched, so the address wasn\'t sent.';
      $('findstatus').className = 'error';
    });
  });
  setUpCreate();
  setUpPublish();
  setUpKeyFiles();
  setUpBackup();
}

function setUpBackup() {
  const say = (text, isError) => { $('backupstatus').textContent = text; $('backupstatus').className = isError ? 'error' : 'ok'; };
  const restored = sessionStorage.getItem('restored');
  if (restored) say(restored);
  sessionStorage.removeItem('restored');

  const box = $('sync');
  send({ type: 'getSync' }).then((res) => {
    $('syncbox').hidden = !res.available;
    box.checked = res.on;
  });
  box.addEventListener('change', async () => {
    const res = await send({ type: 'setSync', on: box.checked });
    if (res.error) {
      box.checked = !box.checked;
      say(`Sync was not changed: ${res.error.message}`, true);
    } else if (box.checked) location.reload(); // show what arrived
    else say('This browser has stopped syncing. Your other computers keep their settings.');
  });

  $('backupform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = $('backuppassword').value;
    if (password !== $('backupagain').value) return say('The two passwords are different.', true);
    say('Locking the backup\u2026');
    const res = await send({ type: 'exportBackup', password, includePrivateKey: $('backupkey').checked });
    if (res.error) return say(res.error.message, true);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([res.data], { type: 'application/pgp-encrypted' }));
    link.download = `gpg-for-gmail-backup-${new Date().toISOString().slice(0, 10)}.asc`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    if ($('backupkey').checked) $('havebackup').hidden = false;
    e.target.reset();
    say('Backup saved to your Downloads folder. Keep it somewhere safe.');
  });

  $('restoreform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = $('restorefile').files[0];
    if (file.size > 2 * 1024 * 1024) return say('That file is too big to be a backup.', true);
    if ($('replacekey').checked && !window.confirm('Replace the key saved here with the one in this backup? Without a backup of the old key, mail encrypted to it can never be opened.')) return;
    say('Opening the backup\u2026');
    const res = await send({ type: 'restoreBackup', data: await file.text(), password: $('restorepassword').value, replaceKey: $('replacekey').checked });
    if (res.error) {
      if (res.error.code === 'KEY_EXISTS') $('replacebox').hidden = false;
      return say(res.error.message, true);
    }
    sessionStorage.setItem('restored', `Restored. ${res.added} public key${res.added === 1 ? '' : 's'} added${res.restoredKey ? ', and your private key' : ''}. Tick each email service again if your browser asks. ${res.syncProblem || ''}`);
    location.reload();
  });
}

async function findKey(email) {
  const status = $('findstatus');
  const results = $('findresults');
  const say = (text, isError) => { status.textContent = text; status.className = isError ? 'error' : 'ok'; };
  results.replaceChildren();
  say('Searching\u2026');
  const res = await send({ type: 'findKey', email });
  if (res.error) return say(res.error.message, true);
  say(res.keys.length ? `Found in ${res.source}. Check the fingerprint with them before you rely on it.` : `No key found for ${email}.`, !res.keys.length);

  for (const key of res.keys) {
    const box = document.createElement('p');
    box.style.whiteSpace = 'pre-wrap';
    box.textContent = `${key.userIDs.join(', ')}\nFingerprint: ${key.fingerprint.replace(/(.{4})/g, '$1 ').trim()}\n`;
    if (key.saved) box.append('Already saved.');
    else if (key.conflict) box.append('You already have a different key saved for this address. To use this one, remove the old one first.');
    else {
      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Save this key';
      save.addEventListener('click', async () => {
        const added = await send({ type: 'addPublicKeys', armored: key.armored });
        if (added.error) return say(added.error.message, true);
        save.replaceWith('Saved.');
        showPublicKeys(added.keys);
      });
      box.append(save);
    }
    results.append(box);
  }

  // Only the store builds can ask for one more site.
  if (globalThis.__STORE__ && res.unreached) {
    const domain = email.split('@')[1].toLowerCase();
    const origins = [`https://openpgpkey.${domain}/*`, `https://${domain}/*`];
    if (await api.permissions.contains({ origins })) return;
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.textContent = `Also check ${domain}'s own directory`;
    // The browser only asks from directly inside a click.
    allow.addEventListener('click', async () => {
      if (await api.permissions.request({ origins })) findKey(email);
    });
    results.append(allow);
  }
}

refresh();

// Opens a file without going through an email page.
function setUpOpenFile() {
  const say = (text, isError) => { $('openstatus').textContent = text; $('openstatus').className = isError ? 'error' : 'ok'; };
  const add = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    $('opened').appendChild(el);
    return el;
  };
  // Never a real file type, so a saved attachment can't open as a page here.
  const saveButton = (text, name, data) => add('button', text).addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([fromBase64(data)], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  $('openfile').addEventListener('change', () => { $('opened').replaceChildren(); say(''); });
  $('openform').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('opened').replaceChildren();
    const file = $('openfile').files[0];
    if (file.size > 45 * 1024 * 1024) return say('Files up to 45 MB can be opened.', true);
    say('Opening\u2026');
    const data = toBase64(new Uint8Array(await file.arrayBuffer()));
    const res = await send({ type: 'decryptAny', data, name: file.name, passphrase: $('openpass').value || undefined });
    if (res.error) return say(res.error.message, true);
    say(`Opened.${res.signature ? ` ${describeSignature(res.signature).text}` : ''}`);
    if (res.kind !== 'mime') return saveButton(`Save ${res.name}`, res.name, res.data);
    const { message } = res;
    add('h3', message.subject || '(no subject)');
    if (message.from) add('p', `From: ${message.from} (the sender wrote this line, so it doesn\u2019t prove who they are)`);
    add('pre', message.text || (message.html ? htmlToText(message.html) : '') || '(empty message)');
    for (const att of message.attachments) saveButton(`Save ${att.filename}`, att.filename, att.data);
  });
}

if (globalThis.__PREVIEW__) setUpOpenFile();
