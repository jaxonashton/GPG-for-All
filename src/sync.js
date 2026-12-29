// Copies the email service choices and saved public keys through the browser's
// own sync, so they arrive on another computer. Opt-in. The private key and
// passphrase are never put there: they move in a backup file (backup.js).
//
// Each key is its own item, because sync limits the size of one item. A removed
// key is kept as null, so that only a real removal deletes it elsewhere: sync
// data that is merely cleared deletes nothing.
import * as openpgp from 'openpgp';

const PREFIX = 'pk:';
const item = (key) => PREFIX + key.getFingerprint().toUpperCase();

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

  async function pushKeys(keys) {
    if (!keys.length || !await isOn()) return;
    await remote.set(Object.fromEntries(keys.map((key) => [item(key), key.armor()])));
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
    for (const [name, armored] of Object.entries(all)) {
      if (!name.startsWith(PREFIX)) continue;
      if (armored === null) keys.delete(name);
      else keys.set(name, armored);
    }
    await local.set({ publicKeys: [...keys.values()] });
    return true;
  }

  async function turn(on) {
    await local.set({ sync: Boolean(on) });
    if (!on || !remote) return; // turning off leaves other computers as they are
    // Keys saved here go up first, so an old removal can't delete them.
    const mine = await localKeys();
    await remote.set({ syncOn: true, ...Object.fromEntries(mine) });
    await pull();
    await pushServices();
  }

  return { isOn, pull, turn, pushServices, pushKeys, forgetKey };
}
