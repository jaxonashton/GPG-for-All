# Firefox Add-ons listing

Copy each block into the matching field on addons.mozilla.org. Field names may differ slightly from the ones here.

## Files to upload

| What | File | Made by |
|---|---|---|
| Add-on | `build/GPG-for-Gmail-firefox-3.0.0.zip` | `npm run firefox` |
| Source code | `build/GPG-for-Gmail-firefox-source.zip` | `npm run firefox:source` |

- **Where to distribute:** On this site
- **Compatibility:** Firefox (desktop) only. Leave Firefox for Android unticked.
- **Do you need to submit source code?** Yes, because the add-on is bundled with esbuild.

## Listing

**Name:** GPG for Gmail™ (filled in from the package)

**Summary**

```text
Decrypt PGP-encrypted messages in Gmail™, iCloud Mail, Outlook and Yahoo Mail with one click. Your private key stays on your computer.
```

**Description**

```text
Read and write PGP-encrypted email: decrypt in Gmail™, iCloud Mail, Outlook and Yahoo Mail, and encrypt and sign in Gmail.

Open a message, click Decrypt, and the encrypted text on the page is replaced with the readable version. Decryption happens on your computer.

HOW IT WORKS
1. Create a key in the add-on's settings, or paste your armored private key.
2. To use iCloud Mail, Outlook or Yahoo Mail, tick it in the settings and allow access.
3. Open an encrypted email.
4. Click the Decrypt button in the bottom-right corner and enter your passphrase if asked.

PRIVATE BY DESIGN
• Your private key, passphrase and messages are never sent to us.
• Nothing is looked up or published unless you ask, and Firefox asks your permission first. Finding a public key sends the address to its domain and keys.openpgp.org. Publishing sends your public key, with the name and address on it, to keys.openpgp.org.
• Sync is off unless you turn it on. It sends your email service choices and saved public keys through your browser account.
• No account, ads, analytics or tracking.
• It runs only on Gmail, and on iCloud Mail, Outlook and Yahoo Mail if you turn them on.
• Your passphrase isn't saved unless you choose to save it.
• After you unlock your key, it stays in memory until an hour passes without use or you quit the browser.
• Open source, so you can check how it works.

GOOD TO KNOW
• Decrypts messages in the email text and PGP/MIME email (an attachment called encrypted.asc). In iCloud Mail, Outlook and Yahoo Mail you download that attachment and choose it.
• Encrypts and signs messages and files from Gmail's compose window, as inline PGP.
• Checks signatures, creates keys, and finds and publishes public keys.
• Your private key is saved in your browser's extension storage. Protect it with a strong passphrase, and only use the add-on on a computer you trust.

Gmail is a trademark of Google LLC. iCloud is a trademark of Apple Inc. Outlook is a trademark of Microsoft. Yahoo is a trademark of Yahoo. This add-on is not affiliated with or endorsed by any of them.
```

| Field | Value |
|---|---|
| Experimental | No |
| Requires payment | No |
| Category | Privacy & Security |
| Support website | https://github.com/jaxonashton/GPG-for-Gmail/issues |
| Homepage | https://jfmedia.app/gpg-for-gmail/ |
| License | GNU Lesser General Public License v3.0. The project is "v3.0 or later", so pick that if it's offered. |
| Privacy policy | Paste the "GPG for Gmail" section of https://jfmedia.app/privacy/ and add the link. |

A support email is optional and would be public.

**Images:** `icon-128.png`, then `screenshot-1-encrypted.png`, `screenshot-2-decrypted.png`, `screenshot-3-passphrase.png` and `screenshot-4-settings.png`.

## Notes for reviewers

```text
The add-on decrypts and checks PGP messages on mail.google.com, and on iCloud Mail, Outlook and Yahoo Mail if the user turns them on, and encrypts and signs in Gmail's compose window. For PGP/MIME email on Gmail, content.js fetches the open email's encrypted.asc attachment from Gmail itself. It contacts keys.openpgp.org or a domain's Web Key Directory only when the user searches for or publishes a key. That sends an email address (and, when publishing, the name on the key), so the manifest lists personallyIdentifyingInfo as optional data collection, and the settings page asks for it at the first search or publish.

BUILD: see BUILD-FIREFOX.md in the source package (npm ci, then npm run firefox). The bundled libraries are openpgp 6.3.3 and postal-mime 4.2.1, unmodified from npm.

TO TEST
Test files: https://github.com/jaxonashton/GPG-for-Gmail/tree/master/store
1. Click the add-on's toolbar button. Paste all of reviewer-test-key.asc into "Armored private key" and save.
2. Email the contents of reviewer-test-message.txt to a Gmail account as plain text.
3. Open that email in Gmail and click Decrypt (bottom right).
4. Enter the passphrase: store-review-only
The encrypted block becomes a short message about a venue. The key is a throwaway made for this test.
```
