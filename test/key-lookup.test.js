// Finding keys online, with a pretend network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as openpgp from 'openpgp';
import { findKeys, wkdHash, wkdUrls } from '../src/key-lookup.js';
import { keyEmails } from '../src/pgp.js';

const make = (userIDs, extra = {}) => openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs, format: 'object', ...extra });
const bob = (await make([{ email: 'bob@example.com' }, { email: 'victim@other.org' }])).publicKey;
const carol = (await make([{ email: 'carol@example.com' }])).publicKey;

// `routes` maps the start of a URL to a key, a status number or nothing at all.
const network = (routes, asked = []) => async (url) => {
  asked.push(url);
  const hit = Object.entries(routes).find(([start]) => url.startsWith(start))?.[1];
  if (hit === undefined) throw new TypeError('Failed to fetch');
  if (typeof hit === 'number') return new Response('', { status: hit });
  return new Response(url.includes('/vks/') ? hit.armor() : hit.write());
};

test('WKD addresses follow the published example', async () => {
  assert.equal(await wkdHash('Joe.Doe'), 'iy9q119eutrkn8s1mk4r39qejnbu3n5q');
  assert.deepEqual(await wkdUrls('Joe.Doe@Example.ORG'), [
    'https://openpgpkey.example.org/.well-known/openpgpkey/example.org/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
    'https://example.org/.well-known/openpgpkey/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
  ]);
});

test('refuses addresses that would change where it looks', async () => {
  for (const bad of ['bob', 'bob@localhost', 'bob@example.com/x', 'bob@exa mple.com', 'bob@example.com:8080', 'a@b@example.com', 'bob@127.0.0.1']) {
    await assert.rejects(findKeys(bad, network({})), { code: 'BAD_ADDRESS' }, bad);
  }
});

test('asks the domain first, and keeps only the name that was searched for', async () => {
  const asked = [];
  const res = await findKeys('Bob@Example.com', network({ 'https://openpgpkey.example.com/': bob }, asked));
  assert.equal(asked.length, 1);
  assert.equal(res.source, "example.com's key directory");
  assert.deepEqual(keyEmails(res.keys[0]), ['bob@example.com']);
  assert.deepEqual(keyEmails(await openpgp.readKey({ armoredKey: res.keys[0].armor() })), ['bob@example.com']);
});

test('tries the second WKD address, then the key server', async () => {
  const direct = await findKeys('bob@example.com', network({ 'https://example.com/': bob }));
  assert.equal(direct.keys.length, 1);
  const asked = [];
  const res = await findKeys('bob@example.com', network({ 'https://example.com/': 404, 'https://keys.openpgp.org/': bob }, asked));
  assert.equal(asked.length, 3);
  assert.equal(res.source, 'keys.openpgp.org');
  assert.equal(res.unreached, true);
});

test('ignores a key for somebody else, or an expired one', async () => {
  const old = (await make([{ email: 'old@example.com' }], { date: new Date('2000-01-01'), keyExpirationTime: 60 })).publicKey;
  for (const [email, key] of [['bob@example.com', carol], ['old@example.com', old]]) {
    const res = await findKeys(email, network({ 'https://openpgpkey.example.com/': key, 'https://example.com/': 404, 'https://keys.openpgp.org/': 404 }));
    assert.deepEqual(res.keys, [], email);
  }
});

test('says when the key server cannot answer', async () => {
  await assert.rejects(findKeys('bob@example.com', network({ 'https://keys.openpgp.org/': 429 })), { code: 'LOOKUP_FAILED', message: /too many/ });
  await assert.rejects(findKeys('bob@example.com', network({})), { code: 'LOOKUP_FAILED' });
});
