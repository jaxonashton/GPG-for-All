# Chrome Web Store listing

Copy each block into the matching field of the developer dashboard. Field names may differ slightly from the ones here.

## Package

Upload `build/GPG-for-Gmail-chromium-2.2.0.zip` (made by `npm run chromium`). The name and summary come from the package:

- **Name:** GPG for Gmail™
- **Summary:** Decrypt PGP-encrypted messages in Gmail™, iCloud Mail, Outlook and Yahoo Mail. Your private key stays on your computer.

## Store listing

**Description**

```text
Read PGP-encrypted email in Gmail™, iCloud Mail, Outlook and Yahoo Mail.

Open a message, click Decrypt, and the encrypted text on the page is replaced with the readable version. Decryption happens on your computer.

HOW IT WORKS
1. Paste your armored private key into the extension's settings.
2. To use iCloud Mail, Outlook or Yahoo Mail, tick it in the settings and allow access.
3. Open an encrypted email.
4. Click the Decrypt button in the bottom-right corner and enter your passphrase if asked.

PRIVATE BY DESIGN
• Your key, passphrase and messages are never sent to us or anyone else.
• No account, ads, analytics or tracking.
• It runs only on Gmail, and on iCloud Mail, Outlook and Yahoo Mail if you turn them on.
• Your passphrase isn't saved unless you choose to save it.
• After you unlock your key, it stays in memory until an hour passes without use or you quit the browser.
• Open source, so you can check how it works.

GOOD TO KNOW
• You need your own PGP private key.
• It decrypts messages that appear as text in the email, starting with "-----BEGIN PGP MESSAGE-----".
• It opens PGP/MIME email (an attachment called encrypted.asc) and shows the subject, body as plain text, and attachments. In iCloud Mail, Outlook and Yahoo Mail you download that attachment and choose it. It doesn't open other encrypted files.
• It only decrypts. It doesn't encrypt or sign email.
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
Decrypts PGP-encrypted messages and PGP/MIME email that the user opens in Gmail, iCloud Mail, Outlook or Yahoo Mail, using the user's own private key, on the user's computer.
```

**Why it needs `storage`**

```text
Saves the user's PGP private key so they don't have to paste it each time, and their passphrase only if they choose to save it. Session storage, which is kept in memory, holds the unlocked key until an hour passes without use or the browser quits.
```

**Why it needs access to `mail.google.com`**

```text
The extension adds a Decrypt button to Gmail. When the user clicks it, the extension finds PGP message blocks in the open email and replaces them with the decrypted text. For PGP/MIME email, it fetches the email's encrypted.asc attachment from Gmail and shows the decrypted email. It runs on no other site unless the user turns one on.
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
These are the sites that show Outlook on the web, for personal and Microsoft 365 accounts. Access is requested only when the user turns on Outlook, so that the Decrypt button works on their encrypted messages there.
```

**Why it asks for `mail.yahoo.com` (optional)**

```text
This is Yahoo Mail. Access is requested only when the user turns on Yahoo Mail, so that the Decrypt button works on their encrypted messages there.
```

**Remote code:** No, I am not using remote code. All JavaScript, including the OpenPGP.js library, is in the package.

**Data use.** Nothing leaves the computer, but the extension does handle this data, so disclose it:

- [x] **Authentication information:** the private key and passphrase
- [x] **Personal communications:** the text and attachments of encrypted emails
- [x] **Website content:** the PGP blocks and encrypted.asc attachments it reads from the email page
- [ ] Leave the other types unticked.

Read the three statements about selling, transferring and using data before you tick them. They match how the extension works today: data isn't sold or transferred, isn't used for anything beyond decrypting, and isn't used for credit or lending decisions.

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
