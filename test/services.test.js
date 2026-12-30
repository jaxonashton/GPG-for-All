// Microsoft 365 used to be part of the Outlook choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let stored = {};
globalThis.browser = {
  storage: { local: { get: async () => structuredClone(stored), set: async (o) => Object.assign(stored, structuredClone(o)) } },
};
const { listServices, setService } = await import('../src/services.js');
const on = async () => Object.fromEntries((await listServices()).map((s) => [s.id, s.on]));

test('someone who had Outlook on still has Microsoft 365', async () => {
  stored = { services: { outlook: true } };
  assert.equal((await on()).microsoft365, true);
  await setService('outlook', false);
  assert.deepEqual([(await on()).outlook, (await on()).microsoft365], [false, true]);
});

test('for everyone else the two are separate, and off', async () => {
  stored = {};
  assert.equal((await on()).microsoft365, false);
  await setService('outlook', true);
  assert.equal((await on()).microsoft365, false);
});
