// The OpenPGP work, kept free of browser APIs so it can be tested under Node.
import * as openpgp from 'openpgp';

export async function unlockKey(armoredKey, passphrase) {
  const key = await openpgp.readPrivateKey({ armoredKey });
  if (key.isDecrypted()) return key;
  if (!passphrase) throw codedError('NEED_PASSPHRASE', 'Your key is protected by a passphrase.');
  try {
    return await openpgp.decryptKey({ privateKey: key, passphrase });
  } catch (err) {
    throw codedError('BAD_PASSPHRASE', 'That passphrase does not unlock your key.');
  }
}

const MIN_PASSPHRASE = 10;

// A new key, in the older Curve25519 form that GnuPG and Proton can both read.
export async function createKey({ name, email, passphrase }) {
  const who = { name: String(name || '').trim(), email: String(email || '').trim() };
  if (!who.name || /[<>()]/.test(who.name)) throw codedError('BAD_NAME', 'Enter your name, without brackets.');
  if (!/^[^@\s<>()]+@[^@\s<>()]+\.[^@\s<>()]+$/.test(who.email)) throw codedError('BAD_ADDRESS', 'Enter your email address, such as name@example.com.');
  if (!passphrase || passphrase.length < MIN_PASSPHRASE) throw codedError('WEAK_PASSPHRASE', `Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  return openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [who], passphrase, format: 'armored' });
}

export async function decryptArmored(armoredMessage, key) {
  let message;
  try {
    message = await openpgp.readMessage({ armoredMessage });
  } catch (err) {
    throw codedError('BAD_MESSAGE', `The encrypted text looks damaged: ${err.message}`);
  }
  try {
    const { data } = await openpgp.decrypt({ message, decryptionKeys: key });
    return data;
  } catch (err) {
    throw codedError('CANNOT_DECRYPT', `This message was not encrypted to your key, or it is corrupt. (${err.message})`);
  }
}

export async function readPublicKeys(armoredKeys) {
  let keys;
  try {
    keys = await openpgp.readKeys({ armoredKeys });
  } catch (err) {
    throw codedError('BAD_KEY', `That does not look like a PGP key: ${err.message}`);
  }
  if (keys.length === 0) throw codedError('BAD_KEY', 'No key found in that text.');
  if (keys.some((k) => k.isPrivate())) {
    throw codedError('PRIVATE_KEY', 'That is a private key. Paste a public key here.');
  }
  return keys;
}

export function keyEmails(key) {
  return key.users
    .map((u) => u.userID && u.userID.email)
    .filter(Boolean)
    .map((e) => e.toLowerCase());
}

export function describePublicKey(key) {
  return {
    fingerprint: key.getFingerprint().toUpperCase(),
    userIDs: key.getUserIDs(),
    emails: keyEmails(key),
  };
}

// Matches addresses to keys. Returns the keys to encrypt to and the addresses
// that have no key on file.
export function pickRecipientKeys(keys, emails) {
  const picked = [];
  const missing = [];
  for (const email of emails) {
    const wanted = email.trim().toLowerCase();
    const key = keys.find((k) => keyEmails(k).includes(wanted));
    if (!key) missing.push(wanted);
    else if (!picked.includes(key)) picked.push(key);
  }
  return { keys: picked, missing };
}

export async function encryptText(text, { encryptionKeys, signingKey }) {
  try {
    return await openpgp.encrypt({
      message: await openpgp.createMessage({ text }),
      encryptionKeys,
      signingKeys: signingKey || undefined,
    });
  } catch (err) {
    throw codedError('CANNOT_ENCRYPT', `Could not encrypt: ${err.message}`);
  }
}

export async function signText(text, signingKey) {
  try {
    return await openpgp.sign({
      message: await openpgp.createCleartextMessage({ text }),
      signingKeys: signingKey,
    });
  } catch (err) {
    throw codedError('CANNOT_SIGN', `Could not sign: ${err.message}`);
  }
}

// Works out whether a message's signature can be trusted, given the sender
// public keys we have on file.
export async function signatureStatus(signatures, verificationKeys = []) {
  if (!signatures || signatures.length === 0) return { status: 'none' };
  let failed = null;
  for (const sig of signatures) {
    const key = verificationKeys.find((k) => k.getKeys(sig.keyID).length > 0);
    const who = key ? { signer: key.getUserIDs()[0] || '', fingerprint: key.getFingerprint().toUpperCase(), emails: keyEmails(key) } : {};
    try {
      await sig.verified;
      return { status: 'valid', ...who };
    } catch (err) {
      if (/Could not find signing key/i.test(err.message)) continue;
      failed = { status: /revoked/i.test(err.message) ? 'revoked' : 'invalid', ...who, detail: err.message };
    }
  }
  return failed || { status: 'unknown' };
}

// Checks a message that is signed but not encrypted.
export async function verifySigned(armored, verificationKeys = []) {
  let message;
  try {
    message = await openpgp.readCleartextMessage({ cleartextMessage: armored });
  } catch (err) {
    throw codedError('BAD_MESSAGE', `The signed text looks damaged: ${err.message}`);
  }
  const res = await openpgp.verify({ message, verificationKeys });
  return { text: res.data, signature: await signatureStatus(res.signatures, verificationKeys) };
}

// Decrypts armored text or binary bytes. `format` is 'utf8' for text or
// 'binary' for files and PGP/MIME payloads.
export async function decryptMessage({ armored, binary }, key, verificationKeys = [], format = 'utf8') {
  let message;
  try {
    message = armored
      ? await openpgp.readMessage({ armoredMessage: armored })
      : await openpgp.readMessage({ binaryMessage: binary });
  } catch (err) {
    throw codedError('BAD_MESSAGE', `The encrypted data looks damaged: ${err.message}`);
  }
  try {
    const res = await openpgp.decrypt({ message, decryptionKeys: key, verificationKeys, format });
    return { data: res.data, filename: res.filename || '', signature: await signatureStatus(res.signatures, verificationKeys) };
  } catch (err) {
    throw codedError('CANNOT_DECRYPT', `This was not encrypted to your key, or it is corrupt. (${err.message})`);
  }
}

export async function encryptBinary(bytes, filename, { encryptionKeys, signingKey }) {
  try {
    return await openpgp.encrypt({
      message: await openpgp.createMessage({ binary: bytes, filename }),
      encryptionKeys,
      signingKeys: signingKey || undefined,
      format: 'binary',
    });
  } catch (err) {
    throw codedError('CANNOT_ENCRYPT', `Could not encrypt: ${err.message}`);
  }
}

export function describeKey(key) {
  return {
    fingerprint: key.getFingerprint().toUpperCase(),
    userIDs: key.getUserIDs(),
    protected: !key.isDecrypted(),
  };
}

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
