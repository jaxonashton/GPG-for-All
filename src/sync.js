// Copies the email service choices and saved public keys through the browser's
// own sync, so they arrive on another computer. Opt-in. The private key and
// passphrase are never put there: they move in a backup file (backup.js).
//
// Two copies of a key are combined, never swapped, so that a revocation or a
// new expiry date survives an older copy arriving from somewhere else.
//
// Each key is its own item, because sync limits the size of one item. A removed
// key is kept as null, so that only a real removal deletes it elsewhere: sync
// data that is merely cleared deletes nothing.
import * as openpgp from 'openpgp';

const PREFIX = 'pk:';
const item = (key) => PREFIX + key.getFingerprint().toUpperCase();

// The first copy, plus whatever only the second one has. Returns the first
// unchanged if the second adds nothing or can't be read. Comparing against one
// side matters: two computers may hold the same key in a different order, and
// must not keep rewriting each other's.
async function combine(first, second) {
  try {
    const [a, b] = await Promise.all([first, second].map((armoredKey) => openpgp.readKey({ armoredKey })));
    const merged = (await a.update(b)).armor();
    return merged === a.armor() ? first : merged;
  } catch {
    return first;
  }
}

export function makeSync(local, remote) {
  // This browser's own choice wins; a new install follows the account.
  async function isOn() {
    if (!remote) return false;
    const { sync } = await local.get('sync');
    return sync ?? (await remote.get('syncOn')).syncOn === true;
  }

  async function localKeys() {
    const { publicKeys = [] } = await local.get('publicKeys');
    const keys = new Map();
    for (const armoredKeys of publicKeys) {
      for (const key of await openpgp.readKeys({ armoredKeys })) keys.set(item(key), key.armor());
    }
    return keys;
  }

  async function pushServices() {
    if (!await isOn()) return;
    const { services } = await local.get('services');
    if (services) await remote.set({ services });
  }

  // Adds this browser's copies to what is already synced. A removed or missing
  // item takes the local copy.
  async function upload(keys) {
    const theirs = await remote.get([...keys.keys()]);
    const changed = {};
    for (const [name, mine] of keys) {
      const next = theirs[name] ? await combine(theirs[name], mine) : mine;
      if (next !== theirs[name]) changed[name] = next;
    }
    if (Object.keys(changed).length) await remote.set(changed);
  }

  async function pushKeys(keys) {
    if (!keys.length || !await isOn()) return;
    await upload(new Map(keys.map((key) => [item(key), key.armor()])));
  }

  async function forgetKey(fingerprint) {
    if (await isOn()) await remote.set({ [PREFIX + fingerprint]: null });
  }

  async function pull() {
    if (!await isOn()) return false;
    const all = await remote.get(null);
    if (all.services) {
      const { services = {} } = await local.get('services');
      await local.set({ services: { ...services, ...all.services } });
    }
    const keys = await localKeys();
    const behind = new Map(); // synced copies that lack something saved here
    for (const [name, armored] of Object.entries(all)) {
      if (!name.startsWith(PREFIX)) continue;
      if (armored === null) {
        keys.delete(name);
        continue;
      }
      const mine = keys.get(name);
      if (!mine) keys.set(name, armored);
      else {
        keys.set(name, await combine(mine, armored));
        if (await combine(armored, mine) !== armored) behind.set(name, keys.get(name));
      }
    }
    await local.set({ publicKeys: [...keys.values()] });
    if (behind.size) await upload(behind);
    return true;
  }

  async function turn(on) {
    await local.set({ sync: Boolean(on) });
    if (!on || !remote) return; // turning off leaves other computers as they are
    // Keys saved here go up first, so an old removal can't delete them.
    await remote.set({ syncOn: true });
    await upload(await localKeys());
    await pull();
    await pushServices();
  }

  return { isOn, pull, turn, pushServices, pushKeys, forgetKey };
}
