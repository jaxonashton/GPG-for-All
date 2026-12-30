// Who may pass messages between the page and its email frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let listener;
globalThis.browser = {
  runtime: {
    id: 'test',
    onMessage: { addListener: (fn) => { listener = fn; } },
    onInstalled: { addListener: () => {} },
  },
  storage: { local: { get: async () => ({}) } },
};
await import('../src/background.js');

test('only the main page can reach the email frames, and only in its own tab', async () => {
  const sent = [];
  globalThis.browser.tabs = { sendMessage: async (...args) => { sent.push(args); return true; } };
  const from = (message, frameId) => new Promise((resolve) => listener(message, { id: 'test', frameId, tab: { id: 7 } }, resolve));
  assert.equal((await from({ type: 'askFrames' }, 3)).error.code, 'NOT_ALLOWED');
  assert.equal((await from({ type: 'frameResults', frameId: 4, results: [] }, 3)).error.code, 'NOT_ALLOWED');
  assert.deepEqual(sent, []);
  assert.deepEqual(await from({ type: 'askFrames' }, 0), { found: true });
  await from({ type: 'frameMessages', messages: [['x']], frameId: 99 }, 3);
  await from({ type: 'frameResults', frameId: 3, results: [] }, 0);
  assert.deepEqual(sent, [
    [7, { type: 'findMessages' }],
    [7, { type: 'frameMessages', frameId: 3, messages: [['x']] }, { frameId: 0 }],
    [7, { type: 'showResults', results: [] }, { frameId: 3 }],
  ]);
});
