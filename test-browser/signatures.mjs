// The signature checks, shared by the Chrome and Firefox tests.
//   npm run chromium:signatures && SIGNATURES=1 npm run test:chrome
import { PASS, bob, carol } from './pages.mjs';

export async function signatureChecks({ check, until, addKey, visit, click, dialog, typePassphrase, boxes }) {
  check('settings page takes public keys', await addKey(bob.publicKey) && await addKey(carol.publicKey));
  check('a revoked copy updates the saved key', (await addKey(carol.revoked)).includes('Updated 1 key.'));

  await visit('https://mail.google.com/signed');
  await click('Decrypt');
  await until('passphrase', async () => (await dialog()).includes('Passphrase needed'));
  await typePassphrase(PASS); await click('Unlock');
  const report = await until('report', async () => { const t = await dialog(); return t.includes('Signature check') && t; });
  const fingerprint = bob.fingerprint.replace(/(.{4})/g, '$1 ').trim();
  check('names the signer and fingerprint', report.includes('Signed by bob <bob@example.com>.') && report.includes(fingerprint), report);
  check('says when a message is not signed', report.includes('Not signed.'), report);
  check('says when the key is not saved', report.includes('not in your settings'), report);
  check('says when the key is revoked', report.includes('has been revoked (carol'), report);
  const shown = await boxes();
  check('the text never claims a good signature', shown.length === 4 && !shown.join().includes('Signed by'), JSON.stringify(shown));
  check('only the revoked one is marked red in the text', shown.map((s) => s.includes('WARNING')).join() === 'false,false,false,true' && shown[3].includes('197, 34, 31'), JSON.stringify(shown));
  await click('Close');

  await visit('https://mail.google.com/signed-mime');
  await click('Decrypt');
  const email = await until('signed email', async () => { const t = await dialog(); return t.includes('Signed body') && t; });
  check('warns when the From line is not the signer', email.includes('WARNING: signed by bob') && email.includes('the From line says alice@example.com'), email);
}
