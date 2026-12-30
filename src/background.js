// Runs in the extension's background, away from the Gmail page. The private
// key never leaves here: the page sends ciphertext in and gets plaintext back.
import * as openpgp from 'openpgp';
import { api } from './browser-api.js';
import {
  decryptArmored, describeKey, unlockKey,
  readPublicKeys, describePublicKey, keyEmails, pickRecipientKeys, encryptText, signText,
  decryptMessage, encryptBinary, createKey, verifySigned,
} from './pgp.js';
import { extractPGP } from './pgp-blocks.js';
import { toBase64, fromBase64 } from './bytes.js';
import { looksLikeMime, parseMime } from './mime.js';
import { checkForUpdate } from './update.js';
import { sessionKey } from './session-key.js';
import { findKeys, publishKey } from './key-lookup.js';
import { checkConsent } from './consent.js';
import { makeSync } from './sync.js';
import { makeBackup, readBackup } from './backup.js';
import { listServices, registerScripts, setService, startUnticked } from './services.js';

let unlockedKey = null; // kept in memory only, dropped when the browser unloads the worker
const session = sessionKey(globalThis.__STORE__ ? api.storage.session : undefined);

// Safari keeps "sync" on one computer, so only the store builds offer it.
const sync = makeSync(api.storage.local, globalThis.__STORE__ ? api.storage.sync : undefined);

// A change is already saved here, so failing to copy it must not undo it.
async function copyOut(change) {
  try {
    await change();
    return {};
  } catch (err) {
    return { syncProblem: `Saved on this computer, but not synced: ${err.message}` };
  }
}

async function getSettings() {
  return api.storage.local.get(['privateKey', 'passphrase']);
}

async function getDecryptionKey(passphrase) {
  if (unlockedKey) return unlockedKey;
  const settings = await getSettings();
  if (!settings.privateKey) throw codedError('NO_KEY', 'No private key has been added yet.');
  const kept = await session.load();
  const key = kept
    ? await openpgp.readPrivateKey({ armoredKey: kept })
    : await unlockKey(settings.privateKey, passphrase || settings.passphrase);
  // Only a typed passphrase is worth keeping: otherwise the key unlocks by itself.
  if (!kept && passphrase && !settings.passphrase) await session.save(key.armor());
  // Store builds read the key back each time, so the idle limit always applies.
  if (!globalThis.__STORE__) unlockedKey = key;
  return key;
}

async function forgetUnlockedKey() {
  unlockedKey = null;
  await session.clear();
}

// Public keys used to check signatures: everyone you saved, plus your own.
async function getVerificationKeys() {
  const keys = await loadPublicKeys();
  const own = await getOwnPublicKey();
  if (own) keys.push(own);
  return keys;
}

async function handleDecrypt({ armored, passphrase }) {
  const key = await getDecryptionKey(passphrase);
  if (!globalThis.__SIGNATURES__) return { plaintext: await decryptArmored(armored, key) };
  const { data, signature } = await decryptMessage({ armored }, key, await getVerificationKeys());
  return { plaintext: data, signature };
}

// No private key needed: checking a signature only takes public ones.
async function handleVerify({ armored }) {
  const { text, signature } = await verifySigned(armored, await getVerificationKeys());
  return { plaintext: text, signature };
}

// Decrypts a file, or the encrypted.asc attachment of a PGP/MIME email. A
// PGP/MIME payload is parsed into subject, body and attachments; anything else
// comes back as the decrypted file.
async function handleDecryptAny({ data, name = '', passphrase }) {
  const key = await getDecryptionKey(passphrase);
  const bytes = fromBase64(data);
  const head = new TextDecoder().decode(bytes.subarray(0, 4096));
  let input = { binary: bytes };
  if (head.includes('-----BEGIN PGP MESSAGE-----')) {
    const [block] = extractPGP(new TextDecoder().decode(bytes));
    if (!block) throw codedError('BAD_MESSAGE', 'Could not find a complete PGP message in that file.');
    input = { armored: block };
  }
  const res = await decryptMessage(input, key, globalThis.__SIGNATURES__ ? await getVerificationKeys() : [], 'binary');
  if (looksLikeMime(res.data, name)) {
    const message = await parseMime(res.data);
    if (!globalThis.__SIGNATURES__) return { kind: 'mime', message };
    return { kind: 'mime', message, signature: compareSender(res.signature, message.fromAddress) };
  }
  // Other files are opened only where files can be encrypted.
  if (!globalThis.__COMPOSE__) throw codedError('NOT_MIME', 'That file is not an encrypted email. Choose the encrypted.asc file that came with the email.');
  const fallback = name.replace(/\.(pgp|gpg|asc)$/i, '') || 'decrypted-file';
  const signature = globalThis.__SIGNATURES__ ? res.signature : undefined;
  return { kind: 'file', name: res.filename || fallback, data: toBase64(res.data), signature };
}

// Flags a good signature from a key that isn't for the address in the email's
// own From line. A key with no address can't be compared.
function compareSender(signature, from) {
  if (signature.status !== 'valid' || !from || !signature.emails?.length) return signature;
  if (signature.emails.includes(from.toLowerCase())) return signature;
  return { ...signature, mismatch: from };
}

async function handleSaveKey({ privateKey, passphrase, rememberPassphrase, replace }) {
  const key = await openpgp.readPrivateKey({ armoredKey: privateKey });
  if (passphrase) await unlockKey(privateKey, passphrase); // throws if it's wrong
  if (globalThis.__PREVIEW__) {
    const { unbackedKey } = await api.storage.local.get('unbackedKey');
    if (unbackedKey && unbackedKey !== key.getFingerprint()) {
      throw codedError('NOT_BACKED_UP', 'The key you created here has no backup yet, and this would erase it. Back it up, or remove it first.');
    }
    const saved = (await getSettings()).privateKey;
    if (saved && (await openpgp.readPrivateKey({ armoredKey: saved })).getFingerprint() !== key.getFingerprint()) {
      if (!replace) throw codedError('REPLACE_KEY', 'A different key is already saved here.');
      await api.storage.local.remove('revocationCertificate'); // it belonged to the old key
    }
  }
  await forgetUnlockedKey();
  await api.storage.local.set({ privateKey: key.armor() });
  if (rememberPassphrase && passphrase) await api.storage.local.set({ passphrase });
  else await api.storage.local.remove('passphrase');
  return { key: describeKey(key), passphraseSaved: Boolean(rememberPassphrase && passphrase) };
}

async function handleGetKeyInfo() {
  const settings = await getSettings();
  if (!settings.privateKey) return { key: null };
  const key = await openpgp.readPrivateKey({ armoredKey: settings.privateKey });
  const info = { key: describeKey(key), passphraseSaved: Boolean(settings.passphrase) };
  if (!globalThis.__PREVIEW__) return info;
  const { unbackedKey } = await api.storage.local.get('unbackedKey');
  return { ...info, publicKey: key.toPublic().armor(), unbacked: unbackedKey === key.getFingerprint() };
}

// Makes a new key. It never writes over one that is already saved.
async function handleCreateKey({ name, email, passphrase, rememberPassphrase }) {
  if ((await getSettings()).privateKey) throw codedError('KEY_EXISTS', 'Remove the saved key before creating a new one.');
  const made = await createKey({ name, email, passphrase });
  const key = await openpgp.readPrivateKey({ armoredKey: made.privateKey });
  await forgetUnlockedKey();
  await api.storage.local.set({
    privateKey: made.privateKey,
    revocationCertificate: made.revocationCertificate, // travels in the backup
    unbackedKey: key.getFingerprint(),
  });
  if (rememberPassphrase) await api.storage.local.set({ passphrase });
  else await api.storage.local.remove('passphrase');
  return handleGetKeyInfo();
}

async function handleBackedUp() {
  await api.storage.local.remove('unbackedKey');
  return handleGetKeyInfo();
}

// Lists the public half of your key on keys.openpgp.org. Publishing is hard to
// take back, so a new key must be backed up first.
async function handlePublishKey() {
  await checkConsent();
  const { privateKey, unbackedKey } = await api.storage.local.get(['privateKey', 'unbackedKey']);
  if (!privateKey) throw codedError('NO_KEY', 'No private key has been added yet.');
  const key = await openpgp.readPrivateKey({ armoredKey: privateKey });
  if (unbackedKey === key.getFingerprint()) throw codedError('NOT_BACKED_UP', 'Back up your key before you publish it.');
  const emails = key.users.map((u) => u.userID?.email).filter(Boolean);
  if (!emails.length) throw codedError('NO_ADDRESS', 'This key has no email address, so it can\u2019t be listed.');
  return publishKey(key.toPublic().armor(), emails, (...args) => fetch(...args));
}

// The two files that move a key to GnuPG or another app. The key stays locked
// by its passphrase, which is asked for so a forgotten one shows up now.
async function handleExportKey({ passphrase }) {
  const { privateKey, revocationCertificate } = await api.storage.local.get(['privateKey', 'revocationCertificate']);
  if (!privateKey) throw codedError('NO_KEY', 'No private key has been added yet.');
  const key = await unlockKey(privateKey, passphrase);
  // An imported key came without a certificate, so make one.
  const certificate = revocationCertificate || (await openpgp.revokeKey({ key, format: 'armored' })).publicKey;
  return { fingerprint: key.getFingerprint().toUpperCase(), privateKey, revocationCertificate: certificate };
}

async function handleRemoveKey() {
  await forgetUnlockedKey();
  await api.storage.local.remove(['privateKey', 'passphrase', 'revocationCertificate', 'unbackedKey']);
  return { key: null };
}

async function loadPublicKeys() {
  const { publicKeys = [] } = await api.storage.local.get('publicKeys');
  const keys = [];
  for (const armoredKeys of publicKeys) keys.push(...await openpgp.readKeys({ armoredKeys }));
  return keys;
}

async function handleListPublicKeys() {
  return { keys: (await loadPublicKeys()).map(describePublicKey) };
}

// A newer copy of a saved key is merged into it, so a revocation or a new expiry
// date takes effect. Merging only adds: an old copy can't undo a revocation.
async function handleAddPublicKeys({ armored }) {
  const incoming = await readPublicKeys(armored);
  const saved = new Map((await loadPublicKeys()).map((k) => [k.getFingerprint(), k]));
  const added = [];
  const updated = [];
  for (const key of incoming) {
    const old = saved.get(key.getFingerprint());
    if (!old) {
      saved.set(key.getFingerprint(), key);
      added.push(key);
      continue;
    }
    const merged = await old.update(key);
    if (merged.armor() === old.armor()) continue;
    saved.set(key.getFingerprint(), merged);
    updated.push(merged);
  }
  await api.storage.local.set({ publicKeys: [...saved.values()].map((k) => k.armor()) });
  const problem = globalThis.__PREVIEW__ ? await copyOut(() => sync.pushKeys([...added, ...updated])) : {};
  return { ...(await handleListPublicKeys()), added: added.length, updated: updated.length, ...problem };
}

async function handleRemovePublicKey({ fingerprint }) {
  const kept = (await loadPublicKeys()).filter((k) => k.getFingerprint().toUpperCase() !== fingerprint);
  await api.storage.local.set({ publicKeys: kept.map((k) => k.armor()) });
  const problem = globalThis.__PREVIEW__ ? await copyOut(() => sync.forgetKey(fingerprint)) : {};
  return { ...(await handleListPublicKeys()), ...problem };
}

// Looks a key up online. Saving it is a separate step, once the user has seen it.
async function handleFindKey({ email }) {
  await checkConsent();
  const { keys, source, unreached } = await findKeys(email, (...args) => fetch(...args));
  const wanted = String(email).trim().toLowerCase();
  const saved = (await loadPublicKeys()).filter((k) => keyEmails(k).includes(wanted)).map((k) => k.getFingerprint());
  return {
    source,
    unreached,
    keys: keys.map((key) => ({
      ...describePublicKey(key),
      armored: key.armor(),
      saved: saved.includes(key.getFingerprint()),
      // Another key is already saved for this address, and would still be used.
      conflict: saved.length > 0 && !saved.includes(key.getFingerprint()),
    })),
  };
}

async function handleGetSync() {
  return { available: Boolean(globalThis.__STORE__ && api.storage.sync), on: await sync.isOn() };
}

async function handleSetSync({ on }) {
  await sync.turn(on);
  await registerScripts();
  return handleGetSync();
}

async function pullSynced() {
  try {
    if (await sync.pull()) await registerScripts();
  } catch (err) {
    console.warn('GPG for Gmail could not read synced settings:', err.message);
  }
}

async function handleExportBackup({ password, includePrivateKey }) {
  const { services, publicKeys, privateKey, revocationCertificate } = await api.storage.local.get(['services', 'publicKeys', 'privateKey', 'revocationCertificate']);
  if (includePrivateKey && !privateKey) throw codedError('NO_KEY', 'There is no private key to include.');
  const secret = includePrivateKey ? { privateKey, revocationCertificate } : {};
  return { data: await makeBackup({ services, publicKeys, ...secret }, password) };
}

async function handleRestoreBackup({ data, password, replaceKey }) {
  const backup = await readBackup(data, password);
  const current = (await getSettings()).privateKey;
  const incoming = backup.privateKey;
  const differs = current && incoming
    && (await openpgp.readPrivateKey({ armoredKey: current })).getFingerprint() !== incoming.getFingerprint();
  if (differs && !replaceKey) throw codedError('KEY_EXISTS', 'A different private key is already saved here. Tick the box to replace it, then restore again.');

  let added = 0;
  let problem = {};
  for (const key of backup.publicKeys) {
    const res = await handleAddPublicKeys({ armored: key.armor() });
    added += res.added;
    if (res.syncProblem) problem = { syncProblem: res.syncProblem };
  }
  const { services = {} } = await api.storage.local.get('services');
  await api.storage.local.set({ services: { ...services, ...backup.services } });
  Object.assign(problem, await copyOut(() => sync.pushServices()));
  await registerScripts();
  if (incoming && (!current || differs)) {
    await forgetUnlockedKey();
    await api.storage.local.remove(['passphrase', 'revocationCertificate', 'unbackedKey']);
    await api.storage.local.set({ privateKey: incoming.armor() });
    if (backup.revocationCertificate) await api.storage.local.set({ revocationCertificate: backup.revocationCertificate });
  }
  return { added, restoredKey: Boolean(incoming && (!current || differs)), ...problem };
}

// Your own public key is derived from the saved private key; it is always an
// encryption recipient so you can read your own sent copy.
async function getOwnPublicKey() {
  const { privateKey } = await getSettings();
  if (!privateKey) return null;
  return (await openpgp.readPrivateKey({ armoredKey: privateKey })).toPublic();
}

// Finds the keys for a list of addresses, plus your own key.
async function resolveEncryptionKeys(recipients) {
  const emails = [...new Set((recipients || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
  if (emails.length === 0) throw codedError('NO_RECIPIENTS', 'Add at least one recipient.');
  const own = await getOwnPublicKey();
  const ownEmails = own ? keyEmails(own) : [];
  const { keys, missing } = pickRecipientKeys(await loadPublicKeys(), emails.filter((e) => !ownEmails.includes(e)));
  if (missing.length) {
    const err = codedError('MISSING_KEYS', `No public key saved for: ${missing.join(', ')}`);
    err.missing = missing;
    throw err;
  }
  if (own) keys.push(own);
  if (keys.length === 0) throw codedError('NO_RECIPIENTS', 'Add at least one recipient.');
  return keys;
}

async function handleEncrypt({ text, recipients, sign, passphrase }) {
  const encryptionKeys = await resolveEncryptionKeys(recipients);
  const signingKey = sign ? await getDecryptionKey(passphrase) : null;
  return { armored: await encryptText(text, { encryptionKeys, signingKey }) };
}

async function handleEncryptFile({ name, data, recipients, sign, passphrase }) {
  const encryptionKeys = await resolveEncryptionKeys(recipients);
  const signingKey = sign ? await getDecryptionKey(passphrase) : null;
  const encrypted = await encryptBinary(fromBase64(data), name, { encryptionKeys, signingKey });
  return { name: `${name}.pgp`, data: toBase64(encrypted) };
}

async function handleSign({ text, passphrase }) {
  return { armored: await signText(text, await getDecryptionKey(passphrase)) };
}

// iCloud Mail shows emails in frames, while the button is in the main page
// (frame 0). These pass messages between the two, within the same tab.
const fromMainPage = (sender) => {
  if (!sender.tab || sender.frameId !== 0) throw codedError('NOT_ALLOWED', 'Only the main page can do that.');
};

async function handleAskFrames(message, sender) {
  fromMainPage(sender);
  // Resolves with the first frame that answers. With none, browsers differ.
  const found = await api.tabs.sendMessage(sender.tab.id, { type: 'findMessages' }).catch(() => false);
  return { found: found === true };
}

async function handleFrameMessages({ messages, mime, signed }, sender) {
  if (!sender.tab || !sender.frameId) return {};
  await api.tabs.sendMessage(sender.tab.id, { type: 'frameMessages', frameId: sender.frameId, messages, ...(mime && { mime: true }), ...(signed && { signed }) }, { frameId: 0 }).catch(() => {});
  return {};
}

async function handleFrameResults({ frameId, results, signed }, sender) {
  fromMainPage(sender);
  // The email may have been closed in the meantime.
  await api.tabs.sendMessage(sender.tab.id, { type: 'showResults', results, ...(signed && { signed }) }, { frameId }).catch(() => {});
  return {};
}

// Is there anything to open in an email frame? Decides whether to show the button.
async function handleFramesHave(message, sender) {
  fromMainPage(sender);
  const found = await api.tabs.sendMessage(sender.tab.id, { type: 'haveMessages' }).catch(() => null);
  return { found: typeof found === 'string' ? found : null };
}

const handlers = {
  decrypt: handleDecrypt,
  decryptAny: handleDecryptAny,
  askFrames: handleAskFrames,
  frameMessages: handleFrameMessages,
  frameResults: handleFrameResults,
  ...(globalThis.__COMPOSE__ && {
    encrypt: handleEncrypt,
    encryptFile: handleEncryptFile,
    sign: handleSign,
  }),
  ...((globalThis.__COMPOSE__ || globalThis.__SIGNATURES__) && {
    listPublicKeys: handleListPublicKeys,
    addPublicKeys: handleAddPublicKeys,
    removePublicKey: handleRemovePublicKey,
  }),
  ...(globalThis.__PREVIEW__ && {
    verify: handleVerify,
    framesHave: handleFramesHave,
    findKey: handleFindKey,
    createKey: handleCreateKey,
    backedUp: handleBackedUp,
    exportKey: handleExportKey,
    publishKey: handlePublishKey,
    getSync: handleGetSync,
    setSync: handleSetSync,
    exportBackup: handleExportBackup,
    restoreBackup: handleRestoreBackup,
  }),
  saveKey: handleSaveKey,
  getKeyInfo: handleGetKeyInfo,
  removeKey: handleRemoveKey,
  forgetPassphrase: async () => { await forgetUnlockedKey(); return {}; },
  // Store builds (Chromium and Firefox) are updated by the store, so they never contact GitHub.
  ...(!globalThis.__STORE__ && {
    checkUpdate: () => checkForUpdate({
      store: api.storage.local,
      fetchFn: (...args) => fetch(...args),
      currentVersion: api.runtime.getManifest().version,
    }),
  }),
  getServices: async () => ({ services: await listServices() }),
  setService: async ({ id, on }) => {
    await setService(id, on);
    return globalThis.__PREVIEW__ ? copyOut(() => sync.pushServices()) : {};
  },
  openOptions: async () => { await api.runtime.openOptionsPage(); return {}; },
};

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only accept messages from this extension's own pages and content scripts.
  if (sender.id && sender.id !== api.runtime.id) return false;
  const handler = handlers[message && message.type];
  if (!handler) return false;
  handler(message, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: { code: err.code || 'FAILED', message: err.message, missing: err.missing } }));
  return true; // keep the channel open for the async reply
});

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Open a welcome page the first time the extension is installed (not on updates).
api.runtime.onInstalled.addListener(async (details) => {
  registerScripts(); // an update clears them
  if (globalThis.__PREVIEW__) pullSynced();
  if (details.reason === 'install') {
    await startUnticked(); // before the welcome page reads the choices
    api.tabs.create({ url: api.runtime.getURL('welcome.html') });
  }
});

// Changes arriving from another computer, including right after a new install.
if (globalThis.__PREVIEW__ && globalThis.__STORE__) {
  api.storage.onChanged.addListener((changes, area) => { if (area === 'sync') pullSynced(); });
}

// Only the Chromium and Firefox builds have a toolbar button.
if (api.action) api.action.onClicked.addListener(() => api.runtime.openOptionsPage());
