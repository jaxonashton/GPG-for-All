// Finds someone's public key online, only when the user asks. First the Web Key
// Directory (WKD) on the address's own domain, then keys.openpgp.org.
// Nothing here saves a key: the user checks it and saves it.
// Also publishes your own public key to keys.openpgp.org.
import * as openpgp from 'openpgp';

const KEYSERVER = 'https://keys.openpgp.org';
const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';
const ADDRESS = /^([^@\s]+)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])$/i;
const MAX_BYTES = 1024 * 1024;

export async function wkdHash(localPart) {
  const data = new TextEncoder().encode(localPart.toLowerCase());
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of new Uint8Array(await crypto.subtle.digest('SHA-1', data))) {
    value = (value << 8) | byte;
    bits += 8;
    for (; bits >= 5; bits -= 5) out += ZBASE32[(value >>> (bits - 5)) & 31];
  }
  return out;
}

function splitAddress(email) {
  const match = ADDRESS.exec(String(email).trim());
  if (!match) throw codedError('BAD_ADDRESS', 'Enter a full email address, such as name@example.com.');
  return { local: match[1], domain: match[2].toLowerCase() };
}

// The two places WKD allows, in the order it says to try them.
export async function wkdUrls(email) {
  const { local, domain } = splitAddress(email);
  const file = `hu/${await wkdHash(local)}?l=${encodeURIComponent(local)}`;
  return [
    `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/${file}`,
    `https://${domain}/.well-known/openpgpkey/${file}`,
  ];
}

// Keeps only keys that can be encrypted to and name this address, and cuts off
// every other name on them. Otherwise one domain could hand over a key that
// also claims somebody else's address.
async function usableKeys(keys, email) {
  const wanted = email.trim().toLowerCase();
  const usable = [];
  for (const found of keys) {
    const key = found.toPublic();
    key.users = key.users.filter((u) => u.userID?.email?.toLowerCase() === wanted);
    if (!key.users.length) continue;
    try {
      await key.getEncryptionKey();
    } catch {
      continue; // expired, revoked or signing only
    }
    usable.push(key);
  }
  return usable;
}

async function download(fetchFn, url) {
  const res = await fetchFn(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return { status: res.status };
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, bytes: bytes.length <= MAX_BYTES ? bytes : undefined };
}

/**
 * Returns { keys, source, unreached }. `source` says where the keys came from.
 * `unreached` is true when the domain's own directory could not be asked: it
 * may not exist, or the browser needs permission to read it.
 */
export async function findKeys(email, fetchFn) {
  const { domain } = splitAddress(email);
  let unreached = false;
  for (const url of await wkdUrls(email)) {
    try {
      const { bytes } = await download(fetchFn, url);
      if (!bytes) continue;
      const keys = await usableKeys(await openpgp.readKeys({ binaryKeys: bytes }), email);
      if (keys.length) return { keys, source: `${domain}'s key directory`, unreached: false };
    } catch {
      unreached = true;
    }
  }

  let answer;
  try {
    answer = await download(fetchFn, `${KEYSERVER}/vks/v1/by-email/${encodeURIComponent(email.trim())}`);
  } catch {
    throw codedError('LOOKUP_FAILED', 'Could not reach keys.openpgp.org. Check your connection and try again.');
  }
  if (answer.status === 429) throw codedError('LOOKUP_FAILED', 'keys.openpgp.org is getting too many searches. Wait a minute and try again.');
  if (answer.status !== 404 && !answer.bytes) throw codedError('LOOKUP_FAILED', `keys.openpgp.org could not answer (error ${answer.status}).`);
  let keys = [];
  if (answer.bytes) {
    try {
      keys = await usableKeys(await openpgp.readKeys({ armoredKeys: new TextDecoder().decode(answer.bytes) }), email);
    } catch {
      throw codedError('LOOKUP_FAILED', 'keys.openpgp.org sent something that is not a key.');
    }
  }
  return { keys, source: 'keys.openpgp.org', unreached };
}

async function post(fetchFn, path, body) {
  let res;
  try {
    res = await fetchFn(`${KEYSERVER}/vks/v1/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw codedError('PUBLISH_FAILED', 'Could not reach keys.openpgp.org. Check your connection and try again.');
  }
  if (res.status === 429) throw codedError('PUBLISH_FAILED', 'keys.openpgp.org is getting too many requests. Wait a minute and try again.');
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer?.status || !answer.token) {
    throw codedError('PUBLISH_FAILED', `keys.openpgp.org did not accept the key (${answer?.error || `error ${res.status}`}).`);
  }
  return answer;
}

// keys.openpgp.org runs Hagrid, which answers with addresses in lowercase and
// domains in their ASCII (punycode) form, however they are written on the key.
function hagridAddress(email) {
  const at = email.lastIndexOf('@');
  let domain = email.slice(at + 1);
  try {
    domain = new URL(`http://${domain}`).hostname;
  } catch { /* not a domain name: compare it as written */ }
  return `${email.slice(0, at)}@${domain}`.toLowerCase();
}

/**
 * Uploads a public key, then asks the server to email a confirmation link to
 * each address that isn't listed yet. Returns { sent, published }: the
 * addresses that were emailed, and those already listed.
 */
export async function publishKey(publicKey, emails, fetchFn) {
  const { token, status } = await post(fetchFn, 'upload', { keytext: publicKey });
  const ours = new Set(emails.map(hagridAddress));
  const having = (...states) => Object.keys(status).filter((email) => ours.has(hagridAddress(email)) && states.includes(status[email]));
  const published = having('published');
  const sent = having('unpublished', 'pending');
  if (sent.length) await post(fetchFn, 'request-verify', { token, addresses: sent });
  else if (!published.length) throw codedError('PUBLISH_FAILED', 'keys.openpgp.org will not list this key. It may be revoked.');
  return { sent, published };
}

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
