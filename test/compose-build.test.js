// The compose switch turns on encrypting, signing, files and public keys, and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let listener;
globalThis.__COMPOSE__ = true;
globalThis.browser = {
  runtime: {
    id: 'test',
    onMessage: { addListener: (fn) => { listener = fn; } },
    onInstalled: { addListener: () => {} },
  },
  storage: { local: { get: async () => ({}), set: async () => {} } },
};
await import('../src/background.js');

const answers = (type) => listener({ type }, { id: 'test' }, () => {});

test('encrypting, signing, files and public keys are on', () => {
  for (const type of ['encrypt', 'encryptFile', 'decryptAny', 'sign', 'listPublicKeys', 'addPublicKeys', 'removePublicKey']) assert.equal(answers(type), true, type);
});

test('the other unfinished features stay off', () => {
  for (const type of ['findKey', 'getSync', 'setSync', 'exportBackup', 'restoreBackup', 'createKey', 'backedUp', 'publishKey']) {
    assert.equal(answers(type), false, type);
  }
});
