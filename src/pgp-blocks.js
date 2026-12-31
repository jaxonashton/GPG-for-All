// Finds armored PGP messages in text copied out of a web page.
// Gmail renders mail with non-breaking spaces and indented lines, which
// break the armor format, so each line is cleaned up before it is parsed.

const BLOCK_RE = /-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/g;

export const BEGIN_MARKER = '-----BEGIN PGP MESSAGE-----';
export const END_MARKER = '-----END PGP MESSAGE-----';

export function extractPGP(text) {
  const normalized = text.replace(/ /g, ' ').replace(/\r\n?/g, '\n');
  const blocks = normalized.match(BLOCK_RE) || [];
  return blocks.map(cleanBlock);
}

// "Hide the subject" puts the real one at the top of the encrypted text.
export function splitSubject(text) {
  const m = /^Subject: (.*)\r?\n\r?\n/.exec(text);
  return m ? { subject: m[1].trim(), body: text.slice(m[0].length) } : { subject: '', body: text };
}

export const SIGNED_BEGIN = '-----BEGIN PGP SIGNED MESSAGE-----';
export const SIGNED_END = '-----END PGP SIGNATURE-----';

// Messages that are signed but not encrypted. The text is what was signed, so
// its lines are left alone; only the signature under it is cleaned up.
export function extractSigned(text) {
  const normalized = text.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
  const blocks = normalized.match(/-----BEGIN PGP SIGNED MESSAGE-----[\s\S]*?-----END PGP SIGNATURE-----/g) || [];
  return blocks.map((block) => {
    const at = block.lastIndexOf('-----BEGIN PGP SIGNATURE-----');
    if (at === -1) return block;
    const lines = block.slice(0, at).replace(/\n$/, '').split('\n');
    const out = [lines[0].trim()];
    let i = 1;
    while (i < lines.length && /^\s*Hash: /.test(lines[i])) out.push(lines[i++].trim());
    if (i < lines.length && lines[i].trim() === '') i++;
    out.push('', ...lines.slice(i));
    return `${out.join('\n')}\n${cleanBlock(block.slice(at))}`;
  });
}

function cleanBlock(block) {
  const lines = block.split('\n').map((line) => line.trim());
  // Armor needs exactly one blank line between the headers and the body.
  // Copying from a page sometimes drops it, or adds extra ones.
  const out = [lines[0]];
  let i = 1;
  while (i < lines.length && /^[A-Za-z-]+: /.test(lines[i])) out.push(lines[i++]);
  out.push('');
  for (; i < lines.length; i++) if (lines[i] !== '') out.push(lines[i]);
  return out.join('\n');
}
