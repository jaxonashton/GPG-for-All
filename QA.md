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
8. Turn on Outlook.com / Hotmail / Live in the settings, then repeat step 3 on Outlook.com. If you have a Microsoft 365 account, turn on Microsoft 365 and repeat step 3 there.
9. In Yahoo Mail and Outlook, open the PGP/MIME test email, download `encrypted.asc` and choose it.
10. In Gmail, start a new message. **Decrypt** moves off the compose window, and every button along its bottom edge works, including Discard draft. Check it again with the window minimized and full screen.

When signature checks are released, or to try them first in a `GPGMAIL_SIGNATURES=1` build, use two throwaway keys that aren't yours:

10. In settings, add one public key. It's listed. Remove it, then add it again.
11. In Gmail, decrypt a message signed with that key. **Signature check** shows the right name and fingerprint.
12. Decrypt an unsigned message, then one signed with the key you didn't add. It says "Not signed", then that the key is not in your settings.
13. Revoke the added key and add the revoked copy in settings. It says the key was updated. The signed message now shows a red warning, in the text too.
14. Open a signed PGP/MIME email whose From address isn't on the signer's key. It warns that they differ.
15. Repeat step 11 in iCloud Mail, Outlook and Yahoo Mail.

In a test build (`GPGMAIL_PREVIEW=1`), until launch: an ordinary email has no button; an encrypted one has **Decrypt**; a signed-only one has **Check signature**, which names the signer in the **Signature check** dialog and never inside the email; an encrypted attachment brings the button up; and **Open an encrypted file** in the settings works.

10. Only if file encryption is in this release: in Gmail, choose **Encrypt files and sign** with several files, allow the downloads if asked, attach the `.pgp` files and send. Download one, click **Decrypt**, then **Choose file…**, and check it opens unchanged.

Also try any feature that is new in this release on the real site.
