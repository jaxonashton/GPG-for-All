# Chrome Web Store listing

Copy each block into the matching field of the developer dashboard. Field names may differ slightly from the ones here.

## Package

Upload `build/GPG-for-Gmail-chromium-3.0.0.zip` (made by `npm run chromium`). The name and summary come from the package:

- **Name:** GPG for Gmail™
- **Summary:** Encrypt and sign in Gmail™. Read PGP email in Gmail, iCloud Mail, Outlook and Yahoo Mail. Your key stays on your computer.

## Store listing

**Description**

```text
Read and write PGP-encrypted email: decrypt in Gmail™, iCloud Mail, Outlook and Yahoo Mail, and encrypt and sign in Gmail.

Open a message, click Decrypt, and the encrypted text on the page is replaced with the readable version. Decryption happens on your computer.

HOW IT WORKS
1. Create a key in the extension's settings, or paste your armored private key.
2. To use iCloud Mail, Outlook or Yahoo Mail, tick it in the settings and allow access.
3. Open an encrypted email.
4. Click the Decrypt button in the bottom-right corner and enter your passphrase if asked.

PRIVATE BY DESIGN
• Your private key, passphrase and messages are never sent to us.
• Nothing is looked up or published unless you ask. Finding a public key sends the address to its domain and keys.openpgp.org. Publishing sends your public key, with the name and address on it, to keys.openpgp.org.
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
• Your private key is saved in your browser's extension storage. Protect it with a strong passphrase, and only use the extension on a computer you trust.

Gmail is a trademark of Google LLC. iCloud is a trademark of Apple Inc. Outlook is a trademark of Microsoft. Yahoo is a trademark of Yahoo. This extension is not affiliated with or endorsed by any of them.
```

| Field | Value |
|---|---|
| Category | Communication |
| Language | English |
| Homepage URL | https://jfmedia.app/gpg-for-gmail/ |
| Support URL | https://jfmedia.app/contact/ |
| Mature content | No |

**Images**

| Field | File |
|---|---|
| Store icon | `icon-128.png` |
| Screenshots, in order | `screenshot-1-encrypted.png`, `screenshot-2-decrypted.png`, `screenshot-3-passphrase.png`, `screenshot-4-settings.png` |
| Small promo tile | `promo-tile-440x280.png` |

## Privacy

**Single purpose**

```text
PGP email: decrypts and checks the messages the user opens in Gmail, iCloud Mail, Outlook or Yahoo Mail, and encrypts and signs the messages they write in Gmail, on the user's computer.
```

**Why it needs `storage`**

```text
Saves the user's PGP private key, the public keys they add and their settings, and their passphrase only if they choose to save it. Sync storage is used only if they turn on sync, for service choices and public keys. Session storage, which is kept in memory, holds the unlocked key until an hour passes without use or the browser quits.
```

**Why it needs access to `mail.google.com`**

```text
The extension adds a Decrypt button to Gmail. When the user clicks it, the extension finds PGP message blocks in the open email and replaces them with the decrypted text. In the compose window, its Encrypt / Sign button reads the draft and recipients and replaces the text with the protected version. For PGP/MIME email, it fetches the email's encrypted.asc attachment from Gmail and shows the decrypted email. It runs on no other site unless the user turns one on.
```

**Why it needs `scripting`**

```text
When the user turns on iCloud Mail, Outlook or Yahoo Mail in the settings, the extension registers its content script for that service's sites. It unregisters it when the user turns the service off.
```

**Why it asks for `www.icloud.com` and `www-mail.icloud-sandbox.com` (optional)**

```text
These are the sites that show iCloud Mail. Access is requested only when the user turns on iCloud Mail, so that the Decrypt button works on their encrypted messages there.
```

**Why it asks for `outlook.live.com`, `outlook.office.com`, `outlook.office365.com` and `outlook.cloud.microsoft` (optional)**

```text
These are the sites that show Outlook on the web, for personal and Microsoft 365 accounts. Access is requested only when the user turns on Outlook.com or Microsoft 365, each for its own sites, so that the Decrypt button works on their encrypted messages there.
```

**Why it asks for `mail.yahoo.com` (optional)**

```text
This is Yahoo Mail. Access is requested only when the user turns on Yahoo Mail, so that the Decrypt button works on their encrypted messages there.
```

**Why it asks for `https://*/*` (optional)**

```text
To find a correspondent's public key in their domain's Web Key Directory. The domain can be anything, so it can't be listed in advance. Access is requested for that one domain, when the user clicks to check it.
```

**Remote code:** No, I am not using remote code. All JavaScript, including the OpenPGP.js library, is in the package.

**Data use.** Disclose what the extension handles:

- [x] **Personally identifiable information:** names and email addresses on keys, and addresses searched for
- [x] **Authentication information:** the private key and passphrase
- [x] **Personal communications:** the text and files the user encrypts or decrypts
- [x] **Website content:** PGP blocks, drafts and encrypted.asc attachments read from the email page
- [ ] Leave the other types unticked.

Read the three statements about selling, transferring and using data before you tick them. Data isn't sold, and leaves the computer only when the user searches for a key, publishes theirs or turns on sync. The extension asks before the first search from its settings, and every time before publishing or searching from Gmail.

**Privacy policy URL:** https://jfmedia.app/privacy/

## Test instructions for reviewers

`reviewer-test-key.asc` is a throwaway key made for this purpose. It's public on purpose and protects nothing.

```text
Test files: https://github.com/jaxonashton/GPG-for-Gmail/tree/master/store
1. Click the extension's toolbar icon. Paste all of reviewer-test-key.asc into "Armored private key" and save.
2. Email the contents of reviewer-test-message.txt to a Gmail account as plain text.
3. Open that email in Gmail and click Decrypt (bottom right).
4. Enter the passphrase: store-review-only
The encrypted block becomes a short message about a venue.
```

## Distribution

Choose **Unlisted** for the first submission. Install that copy, check it on live Gmail, then change it to **Public**.
