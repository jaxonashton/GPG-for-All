// The words for a signature result. For decrypted mail a result is only shown in
// the extension's own dialogs, which an email can't draw or change. Signed-only
// text (test builds) shows it in the page, where an email could imitate it.
export function describeSignature(sig) {
  const name = sig.signer || 'a key you have saved';
  const print = sig.fingerprint ? `\nKey fingerprint: ${sig.fingerprint.replace(/(.{4})/g, '$1 ').trim()}` : '';
  switch (sig.status) {
    case 'valid':
      if (sig.mismatch) return { tone: 'bad', text: `WARNING: signed by ${name}, but the From line says ${sig.mismatch}.${print}` };
      return { tone: 'ok', text: `Signed by ${name}.${print}` };
    case 'revoked':
      return { tone: 'bad', text: `WARNING: signed with a key that has been revoked (${name}). Don\u2019t rely on this signature.${print}` };
    case 'invalid':
      return { tone: 'bad', text: `WARNING: the signature is invalid.${print}` };
    case 'unknown':
      return { tone: 'bad', text: 'Signed, but the sender\u2019s public key is not in your settings, so it could not be checked.' };
    default:
      return { tone: 'none', text: 'Not signed. Nothing shows who wrote it.' };
  }
}

// Whether the decrypted text itself should carry a warning. It never carries a
// good result, because an email could be written to look the same.
export const isBadSignature = (sig) => sig?.status === 'invalid' || sig?.status === 'revoked';
