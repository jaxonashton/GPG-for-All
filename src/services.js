// The email services the extension works with, and whether each is turned on.
//
// Gmail was here first, so it counts as on until a choice is made, and in the
// store builds its site access is part of the install. Every other service starts off, and in the store builds the browser asks
// for access to its sites when it's turned on. Adding a site to the install
// itself would make Chrome turn the extension off for everyone who has it,
// until they accept.
//
// Safari lists every site up front and grants each one separately, so ticking a
// service asks there too. It stays ticked if Safari says no: access can still
// be allowed from Safari's toolbar.
import { api } from './browser-api.js';
import { OUTLOOK_COM_HOSTS, MICROSOFT365_HOSTS } from './outlook-hosts.js';

export const SERVICES = [
  { id: 'gmail', name: 'Gmail', builtIn: true, origins: ['https://mail.google.com/*'] },
  { id: 'icloud', name: 'iCloud Mail', origins: ['https://www.icloud.com/*', 'https://www-mail.icloud-sandbox.com/*'] },
  { id: 'outlook', name: 'Outlook.com / Hotmail / Live', origins: OUTLOOK_COM_HOSTS.map((host) => `https://${host}/*`) },
  // Was part of 'outlook' up to 2.2.0, so it follows that choice until made.
  { id: 'microsoft365', name: 'Microsoft 365', origins: MICROSOFT365_HOSTS.map((host) => `https://${host}/*`), was: 'outlook' },
  { id: 'yahoo', name: 'Yahoo Mail', origins: ['https://mail.yahoo.com/*'] },
];

const needsAccess = (service) => globalThis.__STORE__ && !service.builtIn;

async function chosen() {
  const { services = {} } = await api.storage.local.get('services');
  return (service) => services[service.id] ?? services[service.was] ?? Boolean(service.builtIn);
}

/**
 * A new Safari install starts with nothing ticked: ticking is what makes Safari
 * ask for access. Anyone with a key or a choice already saved is left alone.
 */
export async function startUnticked() {
  if (globalThis.__STORE__) return;
  const { services, privateKey } = await api.storage.local.get(['services', 'privateKey']);
  if (!services && !privateKey) await api.storage.local.set({ services: { gmail: false } });
}

/** For content scripts: calls back with true or false now, and on every change. */
export function watchService(id, callback) {
  const service = SERVICES.find((s) => s.id === id);
  const update = async () => callback((await chosen())(service));
  api.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.services) update(); });
  return update();
}

export async function listServices() {
  const isChosen = await chosen();
  return Promise.all(SERVICES.map(async (service) => ({
    id: service.id,
    name: service.name,
    // Access can also be taken away in the browser's own settings.
    on: isChosen(service) && (!needsAccess(service) || await api.permissions.contains({ origins: service.origins })),
  })));
}

/**
 * Asks for site access. Must run directly in a click, or browsers refuse.
 * Answers 'yes', 'no' (leave the service off), or in Safari 'later' (turn it on,
 * but access still has to be allowed).
 */
export function requestAccess(id) {
  const service = SERVICES.find((s) => s.id === id);
  if (globalThis.__STORE__ && service.builtIn) return Promise.resolve('yes');
  const refused = globalThis.__STORE__ ? 'no' : 'later';
  const answer = (allowed) => (allowed ? 'yes' : refused);
  const ask = api.permissions.request({ origins: service.origins });
  // Safari's answer to a site the install already lists is untested, so an
  // error there must not stop the service being turned on.
  return globalThis.__STORE__ ? ask.then(answer) : ask.then(answer, () => refused);
}

export async function setService(id, on) {
  const service = SERVICES.find((s) => s.id === id);
  if (!service) throw new Error('Unknown email service.');
  const { services = {} } = await api.storage.local.get('services');
  // Changing Outlook.com mustn't change a service that still follows it.
  const followers = SERVICES.filter((s) => s.was === id && services[s.id] === undefined);
  const kept = Object.fromEntries(followers.map((s) => [s.id, Boolean(services[id])]));
  await api.storage.local.set({ services: { ...services, ...kept, [id]: Boolean(on) } });
  await registerScripts();
  // It's off by now, even if the browser won't take the access back.
  if (!on && needsAccess(service)) await api.permissions.remove({ origins: service.origins }).catch(() => {});
}

/** Runs the content script on the services that aren't in the manifest. */
export async function registerScripts() {
  if (!globalThis.__STORE__) return;
  const on = new Set((await listServices()).filter((s) => s.on).map((s) => s.id));
  const have = new Set((await api.scripting.getRegisteredContentScripts()).map((s) => s.id));
  for (const service of SERVICES.filter(needsAccess)) {
    if (on.has(service.id) && !have.has(service.id)) {
      await api.scripting.registerContentScripts([{
        id: service.id, matches: service.origins, js: ['dist/content.js'],
        runAt: 'document_idle', allFrames: true, matchOriginAsFallback: true,
      }]);
    } else if (!on.has(service.id) && have.has(service.id)) {
      await api.scripting.unregisterContentScripts({ ids: [service.id] });
    }
  }
}
