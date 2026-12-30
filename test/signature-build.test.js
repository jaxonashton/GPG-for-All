// A build with only signature checks on, as it would launch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as openpgp from 'openpgp';
import { signatureStatus } from '../src/pgp.js';
import { describeSignature, isBadSignature } from '../src/signature-text.js';

globalThis.__SIGNATURES__ = true;

const generate = (name, format = 'armored') => openpgp.generateKey({
  type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name, email: `${name}@example.com` }], format,
});
const me = await generate('me');
const bob = await generate('bob');
const fingerprint = (await openpgp.readKey({ armoredKey: bob.publicKey })).getFingerprint().toUpperCase();

const store = { privateKey: me.privateKey };
let listener;
globalThis.browser = {
  runtime: { id: 'test', onMessage: { addListener: (fn) => { listener = fn; } }, onInstalled: { addListener: () => {} } },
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

const sign = async (text, signer = bob) => openpgp.encrypt({
  message: await openpgp.createMessage({ text }),
  encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
  signingKeys: signer ? await openpgp.readPrivateKey({ armoredKey: signer.privateKey }) : undefined,
});
const check = async (armored) => (await call({ type: 'decrypt', armored })).signature;
const email = async (from) => Buffer.from(await sign(`Content-Type: text/plain\r\nFrom: ${from}\r\nSubject: s\r\n\r\nBody\r\n`)).toString('base64');
const open = async (from) => call({ type: 'decryptAny', data: await email(from), name: 'encrypted.asc' });

test('saved public keys work, encrypting stays off', async () => {
  assert.equal((await check(await sign('hi'))).status, 'unknown');
  assert.equal((await call({ type: 'addPublicKeys', armored: bob.publicKey })).added, 1);
  for (const type of ['encrypt', 'encryptFile', 'sign']) {
    assert.equal(listener({ type }, { id: 'test' }, () => {}), false, type);
  }
});

test('a good signature names the signer and the key', async () => {
  const sig = await check(await sign('hi'));
  assert.equal(sig.status, 'valid');
  assert.equal(sig.signer, 'bob <bob@example.com>');
  assert.equal(sig.fingerprint, fingerprint);
  assert.equal(describeSignature(sig).tone, 'ok');
});

test('an unsigned message says so', async () => {
  const sig = await check(await sign('hi', null));
  assert.equal(describeSignature(sig).text, 'Not signed. Nothing shows who wrote it.');
});

test('an email whose From line is someone else gets a warning', async () => {
  assert.equal((await open('Bob <BOB@example.com>')).signature.mismatch, undefined);
  const { signature } = await open('Alice <alice@example.com>');
  assert.equal(signature.mismatch, 'alice@example.com');
  assert.equal(describeSignature(signature).tone, 'bad');
  assert.match(describeSignature(signature).text, /From line says alice@example\.com/);
});

test('a name dressed up as an address does not fool the From check', async () => {
  const { signature } = await open('"Bob <bob@example.com>" <alice@example.com>');
  assert.equal(signature.mismatch, 'alice@example.com');
});

test('a signature that does not match is invalid', async () => {
  const key = await openpgp.readKey({ armoredKey: bob.publicKey });
  const failed = Promise.reject(new Error('Signed digest did not match'));
  const sig = await signatureStatus([{ keyID: key.getKeyID(), verified: failed }], [key]);
  assert.equal(sig.status, 'invalid');
  assert.ok(isBadSignature(sig));
});

test('a signature made after the key expired is not accepted', async () => {
  const key = await openpgp.readKey({ armoredKey: bob.publicKey });
  const failed = Promise.reject(new Error('Primary key is expired'));
  assert.equal((await signatureStatus([{ keyID: key.getKeyID(), verified: failed }], [key])).status, 'invalid');
});

test('a revoked copy of a saved key takes effect, and an old copy cannot undo it', async () => {
  const erin = await generate('erin', 'object');
  const armored = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: 'hi' }),
    encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
    signingKeys: erin.privateKey,
  });
  const original = erin.publicKey.armor();
  const revoked = (await openpgp.revokeKey({ key: erin.privateKey, format: 'object' })).publicKey.armor();
  const add = async (key) => {
    const { added, updated, keys } = await call({ type: 'addPublicKeys', armored: key });
    return { added, updated, saved: keys.filter((k) => k.userIDs[0].startsWith('erin')).length };
  };
  assert.deepEqual(await add(original), { added: 1, updated: 0, saved: 1 });
  assert.deepEqual(await add(original), { added: 0, updated: 0, saved: 1 });
  assert.equal((await check(armored)).status, 'valid');
  assert.deepEqual(await add(revoked), { added: 0, updated: 1, saved: 1 });
  assert.equal((await check(armored)).status, 'revoked');
  assert.deepEqual(await add(original), { added: 0, updated: 0, saved: 1 });
  assert.equal((await check(armored)).status, 'revoked');
});

test('a revoked key is reported as revoked', async () => {
  const carol = await generate('carol', 'object');
  const armored = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: 'hi' }),
    encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
    signingKeys: carol.privateKey,
  });
  const revoked = await openpgp.revokeKey({ key: carol.privateKey, format: 'object' });
  await call({ type: 'addPublicKeys', armored: revoked.publicKey.armor() });
  const sig = await check(armored);
  assert.equal(sig.status, 'revoked');
  assert.match(describeSignature(sig).text, /revoked \(carol/);
});
