// Wording shared by the email page and the settings page.
export function signatureNote(sig) {
  if (!sig) return '';
  if (sig.status === 'valid') return ` Signed by ${sig.signer || 'a key you have saved'}.`;
  if (sig.status === 'unknown') return ' Signed, but the sender\u2019s public key is not in your settings, so it could not be checked.';
  if (sig.status === 'invalid') return ' WARNING: the signature is invalid.';
  return '';
}

export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing runs or loads
  doc.querySelectorAll('script, style').forEach((n) => n.remove());
  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}
