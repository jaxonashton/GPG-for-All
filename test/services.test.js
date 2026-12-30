// Microsoft 365 used to be part of the Outlook choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let stored = {};
let permit = async () => true;
globalThis.browser = {
  permissions: { request: (wanted) => permit(wanted) },
  storage: { local: { get: async () => structuredClone(stored), set: async (o) => Object.assign(stored, structuredClone(o)) } },
};
const { listServices, requestAccess, setService, startUnticked } = await import('../src/services.js');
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

test('in Safari, ticking a service asks for its sites but never blocks it', async () => {
  const asked = [];
  permit = async ({ origins }) => { asked.push(...origins); return true; };
  assert.equal(await requestAccess('yahoo'), 'yes');
  assert.deepEqual(asked, ['https://mail.yahoo.com/*']);
  permit = async () => false;
  assert.equal(await requestAccess('yahoo'), 'later');
  permit = async () => { throw new Error('not an optional permission'); };
  assert.equal(await requestAccess('yahoo'), 'later');
});

test('a new Safari install starts with Gmail unticked, an existing one keeps it', async () => {
  stored = {};
  await startUnticked();
  assert.equal((await on()).gmail, false);
  stored = { privateKey: 'saved' };
  await startUnticked();
  assert.equal((await on()).gmail, true);
});
