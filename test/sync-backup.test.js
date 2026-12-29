// Settings moving between computers: browser sync and backup files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as openpgp from 'openpgp';
import { makeSync } from '../src/sync.js';
import { makeBackup, readBackup } from '../src/backup.js';

const make = (email) => openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email }], format: 'object' });
const bob = await make('bob@example.com');
const carol = await make('carol@example.com');
const fp = (key) => key.getFingerprint().toUpperCase();

const area = (data = {}) => ({
  data,
  get: async (keys) => structuredClone(keys === null ? data : Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, data[k]]))),
  set: async (o) => Object.assign(data, structuredClone(o)),
});
const saved = async (local) => (await Promise.all((local.data.publicKeys || []).map((a) => openpgp.readKey({ armoredKey: a })))).map(fp).sort();

test('nothing is synced until it is turned on', async () => {
  const local = area({ publicKeys: [bob.publicKey.armor()], services: { yahoo: true } });
  const remote = area();
  const sync = makeSync(local, remote);
  await sync.pushServices();
  await sync.pushKeys([bob.publicKey]);
  assert.equal(await sync.pull(), false);
  assert.deepEqual(remote.data, {});
});

test('a new install gets the services and keys, never the private key', async () => {
  const remote = area();
  const first = area({ publicKeys: [bob.publicKey.armor()], services: { yahoo: true }, privateKey: 'SECRET', passphrase: 'SECRET' });
  await makeSync(first, remote).turn(true);
  assert.ok(!JSON.stringify(remote.data).includes('SECRET'));
  const second = area();
  await makeSync(second, remote).pull();
  assert.deepEqual(second.data.services, { yahoo: true });
  assert.deepEqual(await saved(second), [fp(bob.publicKey)]);
});

test('removals travel, cleared sync data deletes nothing, and off means off', async () => {
  const remote = area();
  const a = area({ publicKeys: [bob.publicKey.armor(), carol.publicKey.armor()] });
  const b = area();
  await makeSync(a, remote).turn(true);
  await makeSync(b, remote).pull();
  await makeSync(a, remote).forgetKey(fp(bob.publicKey));
  await makeSync(b, remote).pull();
  assert.deepEqual(await saved(b), [fp(carol.publicKey)]);
  delete remote.data[`pk:${fp(carol.publicKey)}`];
  await makeSync(b, remote).pull();
  assert.deepEqual(await saved(b), [fp(carol.publicKey)]);
  await makeSync(b, remote).turn(false);
  await makeSync(a, remote).pushKeys([bob.publicKey]);
  await makeSync(b, remote).pull();
  assert.deepEqual(await saved(b), [fp(carol.publicKey)]);
});

test('a backup opens only with its password', async () => {
  const file = await makeBackup({ services: { yahoo: true }, publicKeys: [bob.publicKey.armor()], privateKey: carol.privateKey.armor() }, 'long enough pw');
  assert.ok(!file.includes('yahoo'));
  const back = await readBackup(file, 'long enough pw');
  assert.deepEqual(back.services, { yahoo: true });
  assert.equal(fp(back.publicKeys[0]), fp(bob.publicKey));
  assert.equal(fp(back.privateKey), fp(carol.publicKey));
  await assert.rejects(readBackup(file, 'wrong password'), { code: 'BAD_PASSWORD' });
  await assert.rejects(readBackup('hello', 'long enough pw'), { code: 'BAD_BACKUP' });
  await assert.rejects(makeBackup({}, 'short'), { code: 'WEAK_PASSWORD' });
});
