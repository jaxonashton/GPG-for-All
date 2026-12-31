// Drives the real background message handlers with a fake browser API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as openpgp from 'openpgp';

globalThis.__PREVIEW__ = true; // these features are off in normal builds
globalThis.__COMPOSE__ = true;
globalThis.__SIGNATURES__ = true; // previews have both on too

const store = {};
let listener;
globalThis.browser = {
  runtime: {
    id: 'test',
    getManifest: () => ({ version: '2.0.1' }),
    getURL: (p) => p,
    onMessage: { addListener: (fn) => { listener = fn; } },
    onInstalled: { addListener: () => {} },
  },
  tabs: { create: () => {} },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (o) => Object.assign(store, o),
      remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; },
    },
  },
};
await import('../src/background.js');

const call = (message) => new Promise((resolve) => listener(message, { id: 'test' }, resolve));
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

const me = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Me', email: 'me@example.com' }], format: 'armored' });
const bob = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Bob', email: 'bob@example.com' }], format: 'armored' });

test('save keys, then encrypt text', async () => {
  assert.ok(!(await call({ type: 'saveKey', privateKey: me.privateKey })).error);
  const added = await call({ type: 'addPublicKeys', armored: bob.publicKey });
  assert.equal(added.added, 1);
  assert.equal((await call({ type: 'addPublicKeys', armored: bob.publicKey })).added, 0); // no duplicate
  const res = await call({ type: 'encrypt', text: 'hello', recipients: ['Bob@Example.com'], sign: true });
  assert.match(res.armored, /BEGIN PGP MESSAGE/);
  const back = await call({ type: 'decrypt', armored: res.armored }); // readable by me: own key is a recipient
  assert.equal(back.plaintext, 'hello');
  assert.equal(back.signature.status, 'valid');
});

test('missing recipient key reports who', async () => {
  const res = await call({ type: 'encrypt', text: 'x', recipients: ['carol@example.com'], sign: false });
  assert.equal(res.error.code, 'MISSING_KEYS');
  assert.deepEqual(res.error.missing, ['carol@example.com']);
});

test('encrypted file round-trips through decryptAny', async () => {
  const bytes = Uint8Array.from({ length: 3000 }, (_, i) => (i * 13) % 256);
  const enc = await call({ type: 'encryptFile', name: 'report.pdf', data: b64(bytes), recipients: ['bob@example.com'], sign: true });
  assert.equal(enc.name, 'report.pdf.pgp');
  const dec = await call({ type: 'decryptAny', data: enc.data, name: enc.name });
  assert.equal(dec.kind, 'file');
  assert.equal(dec.name, 'report.pdf');
  assert.deepEqual(new Uint8Array(Buffer.from(dec.data, 'base64')), bytes);
  assert.equal(dec.signature.status, 'valid');
});

test('an armored PGP/MIME encrypted.asc is parsed into a message', async () => {
  const mime = ['Content-Type: text/plain; charset=utf-8', 'Subject: Hidden subject', 'From: Bob <bob@example.com>', '', 'The body.', ''].join('\r\n');
  const { armored } = await call({ type: 'encrypt', text: mime, recipients: ['bob@example.com'], sign: false });
  const dec = await call({ type: 'decryptAny', data: Buffer.from(armored).toString('base64'), name: 'encrypted.asc' });
  assert.equal(dec.kind, 'mime');
  assert.equal(dec.message.subject, 'Hidden subject');
  assert.match(dec.message.text, /The body/);
});

test('a different key is only replaced when asked, and the key files open', async () => {
  const other = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'other@example.com' }], passphrase: 'other passphrase', format: 'armored' });
  const before = store.privateKey;
  assert.equal((await call({ type: 'saveKey', privateKey: other.privateKey })).error.code, 'REPLACE_KEY');
  assert.equal(store.privateKey, before);
  await call({ type: 'saveKey', privateKey: other.privateKey, replace: true });

  assert.equal((await call({ type: 'exportKey', passphrase: 'wrong' })).error.code, 'BAD_PASSPHRASE');
  const files = await call({ type: 'exportKey', passphrase: 'other passphrase' });
  assert.equal(files.privateKey, store.privateKey);
  assert.ok(!(await openpgp.readPrivateKey({ armoredKey: files.privateKey })).isDecrypted());
  assert.match(files.revocationCertificate, /BEGIN PGP PUBLIC KEY/);
  await call({ type: 'saveKey', privateKey: before, replace: true });
});

test('a new key is never written over, and is flagged until backed up', async () => {
  const make = { type: 'createKey', name: 'New Person', email: 'new@example.com', passphrase: 'long enough pw' };
  assert.equal((await call(make)).error.code, 'KEY_EXISTS');
  await call({ type: 'removeKey' });
  assert.equal((await call({ ...make, passphrase: 'short' })).error.code, 'WEAK_PASSPHRASE');
  const made = await call(make);
  assert.equal(made.unbacked, true);
  assert.match(made.publicKey, /BEGIN PGP PUBLIC KEY/);
  assert.ok(!store.passphrase);
  assert.equal((await call({ type: 'saveKey', privateKey: me.privateKey })).error.code, 'NOT_BACKED_UP');
  assert.equal((await call({ type: 'publishKey' })).error.code, 'NOT_BACKED_UP');

  const file = await call({ type: 'exportBackup', password: 'backup password', includePrivateKey: true });
  assert.equal((await call({ type: 'backedUp' })).unbacked, false);
  await call({ type: 'removeKey' });
  assert.ok(!store.privateKey && !store.revocationCertificate);
  assert.equal((await call({ type: 'restoreBackup', data: file.data, password: 'backup password' })).restoredKey, true);
  assert.match(store.revocationCertificate, /BEGIN PGP PUBLIC KEY/);
});
