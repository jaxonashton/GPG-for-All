// Create, back up, remove and restore a key on the settings page of a preview
// build, then check the two files with GnuPG. Shared by the Chrome and Firefox
// tests, which run only this when PREVIEW=1.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as openpgp from 'openpgp';

const PASS = 'a long new passphrase';

/**
 * page.run(fn, ...args) runs fn in the settings page; page.answer(accept)
 * answers its confirm box; page.setFile(selector, path) fills a file input.
 */
export async function keyFlow(page, { downloads, until, check }) {
  const text = (id) => page.run((i) => document.getElementById(i).textContent, id);
  const hidden = (id) => page.run((i) => document.getElementById(i).closest('[hidden]') !== null, id);
  const says = (id, words) => until(words, async () => (await text(id)).includes(words));
  // Later, so a confirm box doesn't hold up the script that opened it.
  const click = (selector) => page.run((s) => { setTimeout(() => document.querySelector(s).click()); }, selector);
  const fill = (values) => page.run((v) => { for (const [id, value] of Object.entries(v)) document.getElementById(id).value = value; }, values);

  await says('current', 'No key saved');
  check('offers to create a key', !(await hidden('createform')) && await hidden('keyfileform'));
  await fill({ newname: 'New Person', newemail: 'new@example.com', newpass: PASS, newpassagain: PASS });
  await click('#createform button');
  await says('current', 'new@example.com');
  check('creates a key and asks for a backup', !(await hidden('unbacked')) && await hidden('createform'));
  check('no publishing before the backup', await hidden('publish'));
  const fingerprint = (await text('current')).match(/Fingerprint: ([0-9A-F ]+)/)[1];

  await fill({ keyfilepass: 'not the passphrase' });
  await click('#keyfileform button');
  check('a wrong passphrase gets no files', await says('keyfilestatus', 'does not unlock') && (await text('keyfiles')) === '');
  await fill({ keyfilepass: PASS });
  await click('#keyfileform button');
  await says('keyfilestatus', 'Save both files');
  await click('#keyfiles a:nth-child(1)');
  await click('#keyfiles a:nth-child(2)');
  const file = (start) => until(start, async () => {
    const name = readdirSync(downloads).find((n) => n.startsWith(start) && n.endsWith('.asc'));
    return name && readFileSync(join(downloads, name), 'utf8').includes('-----END') && join(downloads, name);
  });
  const keyFile = await file('gpg-key-');
  const revokeFile = await file('gpg-revoke-');
  await until('offer', async () => !(await hidden('havebackup')));
  await click('#havebackup');
  check('the reminder goes once the backup is confirmed', await until('backed up', () => hidden('unbacked')));
  // Cancel only: a test must never publish to the real server.
  await click('#publish');
  await page.answer(false);
  check('offers to publish, and cancelling sends nothing', !(await hidden('publish')) && (await text('publishstatus')) === '');

  await click('#remove');
  await page.answer(false);
  check('cancelling keeps the key', (await text('current')).includes('new@example.com'));
  await click('#remove');
  await page.answer(true);
  check('removes the key after confirming', await says('current', 'No key saved') && (await text('keyfiles')) === '');

  await page.setFile('#keyfile', keyFile);
  await until('file read', () => page.run(() => document.getElementById('key').value.includes('PRIVATE KEY')));
  await fill({ passphrase: PASS });
  await click('#form button');
  await says('current', 'new@example.com');
  check('restores the same key from its file', (await text('current')).includes(fingerprint));

  gnupg(keyFile, revokeFile, await openpgp.encrypt({
    message: await openpgp.createMessage({ text: 'read by GnuPG' }),
    encryptionKeys: (await openpgp.readPrivateKey({ armoredKey: readFileSync(keyFile, 'utf8') })).toPublic(),
  }), check);
}

function gnupg(keyFile, revokeFile, message, check) {
  const home = mkdtempSync(join(tmpdir(), 'g'));
  const gpg = (...args) => execFileSync('gpg', ['--homedir', home, '--batch', '--pinentry-mode', 'loopback', '--passphrase', PASS, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const state = () => gpg('--with-colons', '--list-keys').split('\n').find((l) => l.startsWith('pub:')).split(':')[1];
  try {
    gpg('--import', keyFile);
    writeFileSync(join(home, 'message.asc'), message);
    check('GnuPG imports the key file and decrypts with it', gpg('--decrypt', join(home, 'message.asc')) === 'read by GnuPG' && state() !== 'r');
    gpg('--import', revokeFile);
    check('GnuPG revokes the key with the certificate', state() === 'r', state());
  } catch (err) {
    check('GnuPG reads the backup files', false, err.stderr || err.message);
  } finally {
    try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'all']); } catch {}
    rmSync(home, { recursive: true, force: true });
  }
}
