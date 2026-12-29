import { api, send } from './browser-api.js';

const $ = (id) => document.getElementById(id);
const status = $('status');

function showStatus(text, isError) {
  status.textContent = text;
  status.className = isError ? 'error' : 'ok';
}

function showKey(res) {
  const info = $('current');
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
  const res = await send({
    type: 'saveKey',
    privateKey: $('key').value.trim(),
    passphrase: $('passphrase').value,
    rememberPassphrase: $('remember').checked,
  });
  if (res.error) {
    showStatus(`Not saved: ${res.error.message}`, true);
    return;
  }
  $('key').value = '';
  $('passphrase').value = '';
  showStatus('Key saved.');
  showKey(res);
});

$('remove').addEventListener('click', async () => {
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
  showPubStatus(res.added ? `Added ${res.added} key${res.added === 1 ? '' : 's'}.` : 'Already saved.');
  showPublicKeys(res.keys);
});

if (globalThis.__PREVIEW__) {
  send({ type: 'listPublicKeys' }).then((res) => { if (!res.error) showPublicKeys(res.keys); });
  $('findform').addEventListener('submit', (e) => {
    e.preventDefault();
    findKey($('findemail').value.trim());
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
