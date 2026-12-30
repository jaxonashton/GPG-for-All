// Firefox has add-ons declare what personal data they send, and ask before
// sending it. Looking a key up sends an email address, and publishing sends
// your name and address. Chrome and Safari have no such permission.
import { api } from './browser-api.js';

const DATA = 'personallyIdentifyingInfo';

const declared = () => Boolean(api.runtime.getManifest?.().browser_specific_settings?.gecko?.data_collection_permissions?.optional?.includes(DATA));

/** Asks. Must run directly in a click, or Firefox refuses. */
export function requestConsent() {
  return declared() ? api.permissions.request({ data_collection: [DATA] }) : Promise.resolve(true);
}

export async function checkConsent() {
  if (!declared() || (await api.permissions.getAll()).data_collection?.includes(DATA)) return;
  const err = new Error('Firefox needs your permission before an email address is sent. Search for a key once in settings and choose Allow.');
  err.code = 'NO_CONSENT';
  throw err;
}
