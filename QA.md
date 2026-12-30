# QA before a release

Don't publish a release until both parts pass.

## 1. Automated

```bash
npm run qa
```

Unit tests, then Chrome and Firefox against imitation Gmail, iCloud Mail, Outlook.com and Yahoo Mail pages.

## 2. By hand

The automated tests can't see the real sites or Safari. Use the downloads from the draft release and a throwaway test key, and only open test emails.

In Safari, Chrome and Firefox:

1. Install fresh from the DMG. The welcome page opens.
2. Add the key on the settings page. A wrong passphrase at decrypt time gives a clear error.
3. In Gmail, an ordinary email has no button. An encrypted one has **Decrypt**, the message appears, and **Signature check** says who signed it.
4. Turn on iCloud Mail, then Yahoo Mail, then Outlook.com / Hotmail / Live, and repeat step 3 on each. If you have a Microsoft 365 account, do the same there.
5. Send yourself a PGP/MIME email with an attachment (Thunderbird can make one). In Gmail, **Decrypt** shows the subject, body and attachment, and **Save** downloads it. In iCloud Mail, Outlook and Yahoo Mail, download `encrypted.asc` when asked and choose it.
6. In settings, create a new key in a spare browser profile. Save both backup files, remove the key, and restore it from the key file.
7. Find a public key by email address, and one that doesn't exist. Add a pasted key, remove it, add it again.
   In Firefox, the first search or publish asks for permission. Refusing sends nothing, and searching from Gmail says to allow it in settings first.
8. Publish a throwaway key to keys.openpgp.org only if you accept that it stays public.
9. In Gmail, write a message and use **Encrypt / Sign**: each of encrypt and sign, encrypt only, sign only. Hide the subject once. Send, then open each one.
10. **Encrypt files and sign** with several files, attach the `.pgp` files and send. Download one and open it with **Open an encrypted file** in settings.
11. A signed message that isn't encrypted has **Check signature**. An unsigned one says "Not signed", one from an unknown key says so, and one from a revoked key warns in red.
12. In Chrome and Firefox, turn on sync and check the services and public keys arrive on a second profile. Save a backup file and restore it.
13. Every button along the bottom of Gmail's compose window works with **Decrypt** showing, including Discard draft, also minimized and full screen.
14. The settings page reads well in light and dark, and in a narrow window.

Also try any other feature that is new in this release on the real site.
