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
2. Add the key on the settings page.
3. In Gmail, open a test email and click **Decrypt**. The message appears.
4. Enter a wrong passphrase. You get a clear error.
5. Turn on iCloud Mail in the settings, then repeat step 3 there.
6. Send yourself a PGP/MIME test email with an attachment (Thunderbird can make one). In Gmail, click **Decrypt**: the subject, body and attachment appear, and **Save** downloads the file. In iCloud Mail, download `encrypted.asc` when asked and choose it.
7. Turn on Yahoo Mail in the settings, then repeat step 3 there.
8. Turn on Outlook in the settings, then repeat step 3 on Outlook.com and, if you have one, a Microsoft 365 account.
9. In Yahoo Mail and Outlook, open the PGP/MIME test email, download `encrypted.asc` and choose it.

In a test build (`GPGMAIL_PREVIEW=1`), until launch: an ordinary email has no button; an encrypted one has **Decrypt**; a signed-only one has **Check signature**; an encrypted attachment brings the button up; and **Open an encrypted file** in the settings works.

Also try any feature that is new in this release on the real site.
