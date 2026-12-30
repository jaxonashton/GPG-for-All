// Mock iCloud, Gmail, Outlook.com and Yahoo Mail pages, shared by the Chrome and Firefox tests.
import * as openpgp from 'openpgp';

export const PASS = 'test-pass-1';
export const HOST_ID = 'gpgmail-ui-host';

export const me = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'me', email: 'me@example.com' }], passphrase: PASS, format: 'armored' });
const armored = await openpgp.encrypt({
  message: await openpgp.createMessage({ text: 'Secret one <script>window.pwned=1</script>' }),
  encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
});
// A PGP/MIME email: everything is inside the encrypted.asc attachment.
export const EVIL = '<!doctype html><script>window.pwned=1</script>Attached page';
export const sealed = await openpgp.encrypt({
  message: await openpgp.createMessage({ text: [
    'Subject: Hidden subject', 'From: Bob <bob@example.com>', 'To: me@example.com', 'Content-Type: multipart/mixed; boundary="B"', '',
    '--B', 'Content-Type: text/plain; charset=utf-8', '', 'Sealed text',
    '--B', 'Content-Type: text/html; name="page.html"', 'Content-Disposition: attachment; filename="page.html"', 'Content-Transfer-Encoding: base64', '', Buffer.from(EVIL).toString('base64'),
    '--B--', ''].join('\r\n') }),
  encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
});
// Messages for the signature checks. Carol revoked her key after signing.
const generate = (name) => openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name, email: `${name}@example.com` }], format: 'object' });
const [bobKey, carolKey, daveKey] = await Promise.all(['bob', 'carol', 'dave'].map(generate));
export const bob = { publicKey: bobKey.publicKey.armor(), privateKey: bobKey.privateKey.armor(), fingerprint: bobKey.publicKey.getFingerprint().toUpperCase() };
export const carol = { publicKey: carolKey.publicKey.armor(), revoked: (await openpgp.revokeKey({ key: carolKey.privateKey, format: 'object' })).publicKey.armor() };
const signed = async (text, signer) => openpgp.encrypt({
  message: await openpgp.createMessage({ text }),
  encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
  signingKeys: signer?.privateKey,
});
const block = (message) => `<div>${message.trim().split(/\r?\n/).join('<br>')}</div>`;
const signedThread = (await Promise.all([
  signed('From Bob', bobKey), signed('From nobody'), signed('From Dave', daveKey), signed('From Carol', carolKey),
])).map(block).join('');
const signedMime = await signed('Content-Type: text/plain\r\nFrom: Alice <alice@example.com>\r\nSubject: Signed subject\r\n\r\nSigned body\r\n', bobKey);

const titled = await openpgp.encrypt({
  message: await openpgp.createMessage({ text: 'Subject: Plans\n\nMeet at noon' }),
  encryptionKeys: await openpgp.readKey({ armoredKey: me.publicKey }),
});
const email = `<p>Hi there</p><div>${armored.trim().split(/\r?\n/).join('<br>')}</div><p>Regards</p>`;
const clearsigned = await openpgp.sign({
  message: await openpgp.createCleartextMessage({ text: 'Signed words\nOn two lines' }),
  signingKeys: await openpgp.readPrivateKey({ armoredKey: bob.privateKey }),
});
const inHtml = (s) => `<p>Hi there</p><div>${s.trim().split(/\r?\n/).join('<br>')}</div><p>Regards</p>`;
const escape = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const pages = {
  // Page -> same-site frame -> srcdoc frame that holds the email.
  '/mail/': '<!doctype html><body>Inbox<iframe src="/app/mail" width=900 height=600></iframe>',
  '/app/mail': `<!doctype html><body>List<iframe srcdoc="${escape(`<!doctype html><body>${email}`)}" width=800 height=500></iframe>`,
  // How the real page did it on 2026-12-23: the email is in a frame from another
  // site, as tall as the email. Here it's far taller than the window.
  '/real': '<!doctype html><body>Inbox<iframe src="/real-app" width=900 height=600></iframe>',
  '/real-app': '<!doctype html><body>List<iframe sandbox="allow-same-origin allow-scripts" src="https://www-mail.icloud-sandbox.com/message" width=800 height=4000></iframe><iframe sandbox="allow-same-origin allow-scripts" src="https://www-mail.icloud-sandbox.com/message?2" width=800 height=4000></iframe>',
  '/message': `<!doctype html><style>.fold{display:none}</style><body><div class="mail-message-defaults">${email}<div style="height:3000px"></div></div>`,
  '/real-folded': '<!doctype html><body><iframe src="https://www-mail.icloud-sandbox.com/folded" width=800 height=600></iframe>',
  '/folded': `<!doctype html><style>.fold{display:none}</style><body><blockquote class="fold">${email}</blockquote>`,
  '/photos/': `<!doctype html><body>Photos ${email}`,
  '/direct': `<!doctype html><body>${email}`,
  // Gmail puts each attachment's address on the page. iCloud only shows its name.
  '/mime': '<!doctype html><body>Mail<div download_url="application/octet-stream:encrypted.asc:https://mail.google.com/sealed">encrypted.asc</div>',
  '/mime-elsewhere': '<!doctype html><body>Mail<div download_url="application/octet-stream:encrypted.asc:https://mail.google.com/sealed-elsewhere">encrypted.asc</div>',
  // Without the address attribute there are only links: two for each attachment.
  '/mime-links': `<!doctype html><body>Mail<div>${['version.asc', 'encrypted.asc'].map((name, i) => {
    const link = `<a href="https://mail.google.com/${i ? 'sealed' : 'plain'}?ui=2&amp;attid=0.${i + 1}&amp;permmsgid=msg-1&amp;view=att&amp;disp=safe">`;
    return `<span>${link}<img></a><div>${link}Preview</a><span>${name}</span></div></span>`;
  }).join('')}</div>`,
  '/sealed': sealed,
  '/signed': `<!doctype html><body>${signedThread}`,
  '/signed-mime': '<!doctype html><body>Mail<div download_url="application/octet-stream:encrypted.asc:https://mail.google.com/sealed-signed">encrypted.asc</div>',
  '/sealed-signed': signedMime,
  '/real-mime': '<!doctype html><body>Inbox<iframe src="/real-mime-app" width=900 height=600></iframe>',
  '/real-mime-app': '<!doctype html><body>List<iframe sandbox="allow-same-origin allow-scripts" src="https://www-mail.icloud-sandbox.com/mime-message" width=800 height=400></iframe>',
  '/mime-message': '<!doctype html><body><p>...</p><div><img><div>version.asc</div><div>12 bytes</div></div><div><img><div>encrypted.asc</div><div>2 KB</div></div>',
  '/plain': '<!doctype html><body>Just a normal email',
  // A stand-in for Gmail's compose window, open in the lower right corner.
  '/composing': `<!doctype html><body>Inbox<div>${email}</div><div role="dialog" style="position:fixed;right:16px;bottom:0;width:500px;height:400px;background:#fff"><input name="subjectbox"><div contenteditable="true" role="textbox">Draft</div><button id="discard" style="position:absolute;right:8px;bottom:8px;width:32px;height:32px">x</button></div>`,
  '/clearsigned': `<!doctype html><body>${inHtml(clearsigned)}`,
  '/clearsigned-changed': `<!doctype html><body>${inHtml(clearsigned.replace('Signed words', 'Other words'))}`,
  '/clearsigned-frame': '<!doctype html><body><iframe src="https://www-mail.icloud-sandbox.com/clearsigned" width=800 height=600></iframe>',
  '/pgp-file': '<!doctype html><body>Mail<div><span>report.pdf.pgp</span></div>',
  // Stand-ins for Gmail's compose windows, not copies of its real layout. The To
  // field is as far above the message box as Gmail's is. Beside two drafts is an inbox row, whose address must not become a recipient.
  '/compose': `<!doctype html><body><div role="main"><span email="stranger@example.com">Stranger</span></div>
<div role="dialog" id="one"><div><span email="bob@example.com">Bob</span></div><input name="subjectbox" value="Plans">${'<div>'.repeat(16)}<div contenteditable="true" role="textbox">Meet at noon</div>${'</div>'.repeat(16)}</div>
<div role="dialog" id="two"><input name="subjectbox" value="Other"><div><div contenteditable="true" role="textbox">Second draft</div></div><input type="hidden" name="attach" value="1"></div>`,
  // A reply under a received email, with the quoted text folded away.
  '/reply': `<!doctype html><body><div role="main"><div data-message-id="1"><span email="stranger@example.com">Stranger</span><div>Earlier</div></div>
<div id="one"><div><span email="bob@example.com">Bob</span></div><div><div contenteditable="true" role="textbox">Reply</div></div><div role="button" aria-label="Show trimmed content">...</div></div></div>`,
  // PGP text in a message being written, alone and as a quote under the received email.
  '/drafting': `<!doctype html><body><div role="dialog"><input name="subjectbox" value="Plans"><div><div contenteditable="true" role="textbox">${email}</div></div></div>`,
  '/replying': `<!doctype html><body><div role="main"><div id="received">${email}</div><div><input name="subjectbox" value="Re: Plans"><div contenteditable="true" role="textbox">${email}</div></div></div>`,
  '/titled': `<!doctype html><body><div>${titled.trim().split(/\r?\n/).join('<br>')}</div>`,
  // Two replies with a subject: one that says Re:, one whose box is hidden.
  '/reply-subject': `<!doctype html><body><div role="dialog"><input name="subjectbox" value="Re: Plans"><div><div contenteditable="true" role="textbox">Reply</div></div></div>
<div role="dialog"><input type="hidden" name="subjectbox" value="Plans"><div><div contenteditable="true" role="textbox">Reply</div></div></div>`,
  // A guess at Outlook.com: the email is in the page itself, beside a list, and
  // single letters are shortcuts unless typed into one of the page's own fields.
  '/outlook': `<!doctype html><body><div role="listbox">-----BEGIN PGP MESSAGE----- hQEM</div><div role="document" aria-label="Message body">${email}</div>`,
  // A simple stand-in for Yahoo Mail, not a copy of the real page's layout.
  '/d/folders/1': `<!doctype html><body><div role="main">${email}</div>`,
};
export const CSP = "require-trusted-types-for 'script'; trusted-types 'none'; script-src 'none'; object-src 'none'";

// Gmail may pass a download on to another Google address, which only answers
// requests that come from Gmail's own page.
export const redirectFor = (pathname) => (pathname === '/sealed-elsewhere' ? 'https://mail-attachment.googleusercontent.com/sealed' : null);
export const corsFor = (host, origin) => (host === 'mail-attachment.googleusercontent.com' && origin === 'https://mail.google.com'
  ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {});

export const pageFor = (pathname) => pages[pathname] || pages[pathname.replace('/mail/', '/')] || '';
