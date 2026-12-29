// A backup file: settings, saved public keys and, only if asked for, the
// private key, all locked with a password. It is an ordinary PGP message, so
// `gpg --decrypt` opens it too. The key's passphrase is never included.
import * as openpgp from 'openpgp';
import { readPublicKeys } from './pgp.js';

const FORMAT = 'gpg-for-gmail-backup';
export const MIN_PASSWORD = 10;

export async function makeBackup({ services = {}, publicKeys = [], privateKey, revocationCertificate }, password) {
  if (!password || password.length < MIN_PASSWORD) {
    throw codedError('WEAK_PASSWORD', `Use a backup password of at least ${MIN_PASSWORD} characters.`);
  }
  const text = JSON.stringify({ format: FORMAT, version: 1, services, publicKeys, ...(privateKey && { privateKey }), ...(revocationCertificate && { revocationCertificate }) });
  return openpgp.encrypt({ message: await openpgp.createMessage({ text }), passwords: [password] });
}

// Checks everything in the file before anything is written from it.
export async function readBackup(armoredMessage, password) {
  let message;
  try {
    message = await openpgp.readMessage({ armoredMessage });
  } catch {
    throw codedError('BAD_BACKUP', 'That is not a GPG for Gmail backup file.');
  }
  let text;
  try {
    ({ data: text } = await openpgp.decrypt({ message, passwords: [password] }));
  } catch {
    throw codedError('BAD_PASSWORD', 'That password does not open this backup, or the file is damaged.');
  }
  try {
    const data = JSON.parse(text);
    if (data.format !== FORMAT || data.version !== 1) throw new Error('format');
    const publicKeys = [];
    for (const armored of data.publicKeys) publicKeys.push(...await readPublicKeys(armored));
    const services = Object.fromEntries(Object.entries(data.services).filter(([, on]) => typeof on === 'boolean'));
    const privateKey = data.privateKey ? await openpgp.readPrivateKey({ armoredKey: data.privateKey }) : null;
    const revocationCertificate = privateKey && typeof data.revocationCertificate === 'string' ? data.revocationCertificate : undefined;
    return { services, publicKeys, privateKey, revocationCertificate };
  } catch {
    throw codedError('BAD_BACKUP', 'That is not a GPG for Gmail backup file.');
  }
}

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
