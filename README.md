# Daybook

Daybook is a daily notes workspace with a calendar, linked notes, file attachments, search, previous AI chats, voice dictation, multiple Google accounts, and encrypted export/restore. It is built from [p1tasker](https://github.com/Srinu-ui-cpu/p1tasker) as a static React app and deployed at [daybook-app-s-bb1a.vercel.app](https://daybook-app-s-bb1a.vercel.app).

## Features

- Daily diary, calendar navigation, standalone notes, `[[title]]` links and backlinks
- Global search over note bodies, attachment names and extracted text, and previous chats
- Small attachment cards with image thumbnails, an in-app preview, and a direct download button
- SHA-256 file deduplication: attaching the same bytes again reuses the existing Drive file
- One retrieval layer for Gemini, OpenAI, and Groq BYOK chat, with links to retrieved sources and AI actions inside the diary
- Google sign-in and Drive access; account switching keeps each account's workspace separate, and a trash icon removes a saved connection from this device without deleting Drive data
- A visible, empty `Daybook` folder in My Drive; notes, chats, and attached originals are stored in Google's hidden `appDataFolder`
- Encrypted `.daybook` export containing notes, chats, and original files; restore uploads originals to a different connected Google account
- Browser speech dictation with language selection, automatic insertion of final phrases, and editable text for corrections
- Local OCR for images and scanned PDF pages, and optional audio transcription through the selected BYOK provider; file descriptions can add context for any format

## Local development

```sh
npm ci
npm run dev
```

`npm run build` runs TypeScript and creates `dist`. `npm run test:drive` checks the upload and workspace storage contract with a fake Drive API. `npm run test:auth` checks the server OAuth exchange, encrypted cookie, refresh, and origin protections with a fake Google API.

## Google Cloud setup

1. Create a Google Cloud project and configure an OAuth consent screen.
2. Enable the **Google Drive API**.
3. Create an **OAuth 2.0 Web application** client. Add the exact deployed site origin, `https://daybook-app-s-bb1a.vercel.app`, to **Authorized JavaScript origins**. Add `http://localhost:5173` for local development. The browser token flow does not use a redirect URI.
4. Configure the scopes `userinfo.email`, `userinfo.profile`, `drive.file`, and `drive.appdata` as needed by the consent screen. Add test users while the app is in testing. Google may require verification before broad public access. Google Cloud notes that OAuth client changes may take five minutes to a few hours to take effect.
5. The app defaults to the public Web Client ID supplied for Daybook. Forks can use another client with `VITE_GOOGLE_CLIENT_ID` at build time. The Client ID is not displayed in production settings, but OAuth Client IDs are public identifiers embedded in browser code. **Never put a client secret in a `VITE_*` variable or the browser app.**

Daybook requests the profile and both Drive permissions during **Continue with Google & Drive**. It verifies that both Drive permissions were granted before opening a workspace. Google remembers approved scopes for this Client ID. Daybook remembers the last account on this device and offers a one-click reconnect with an account hint.

Google Identity Services' browser token flow does not provide automatic background refresh. Access tokens expire, and Google requires a new user-driven token request. Daybook warns shortly before expiry and offers **Renew Drive access**; ordinary reconnects generally do not ask for the same permissions again. Unsynced diary edits are cached on this device and merged into Drive after reconnect. The access token itself is never stored in the Drive workspace, backup, or browser storage.

Daybook also includes an optional Vercel authorization-code endpoint at `/api/auth`. Once `GOOGLE_CLIENT_SECRET` and `DAYBOOK_SESSION_KEY` are configured for the production deployment, new connections use Google's code flow. The server exchanges the code for an access and refresh token, encrypts the refresh token in a Secure, HttpOnly, SameSite cookie, and renews access in the background. A separate encrypted cookie is kept per connected Google account. The browser only receives short-lived access tokens. Existing browser-token sessions need one new Google connection to move to this mode. The endpoint remains disabled until both secrets are present. Google can still revoke or expire refresh tokens, so permanent access cannot be guaranteed.

`DAYBOOK_SESSION_KEY` must be 32 random bytes encoded as base64url. Generate and store it as a sensitive Vercel production environment variable; never commit or share its value. Add the existing OAuth Web Client's secret as `GOOGLE_CLIENT_SECRET`, also sensitive and production-only. The popup code flow uses the existing authorized JavaScript origin `https://daybook-app-s-bb1a.vercel.app`; it does not require a new redirect URI. Redeploy after setting both variables. Never put either secret in `VITE_*` or browser storage.

If Google reports `Error 400: origin_mismatch`, check that the exact browser origin and the Client ID built into the site belong to the same OAuth client. Older Daybook releases stored a different Client ID locally; this release ignores that old setting.

## AI and storage

Enter a Gemini, OpenAI, or Groq key in Settings. The key stays in browser session storage and is sent directly to that provider. The app sends retrieved diary, file, and chat excerpts to the selected model. Changing models uses the same local retrieval index. Provider policies apply to content sent to them.

The text index handles plain text, Markdown, CSV, JSON, HTML/XML, text-based PDFs, DOCX, XLSX, and PPTX. Images and scanned PDF pages use browser-based English OCR. Audio can be transcribed when a compatible BYOK provider key is set. Any file can have a user-written description in its preview to make its content available to search and AI. OCR and transcription can make mistakes; some formats, large files, videos, and unsupported languages may need a manual description. The index is stored in the hidden Drive workspace, so it syncs between devices. Large attachments use chunked resumable Drive uploads and streaming SHA-256 hashing. Very large backups may still exceed browser memory. Backup encryption uses Argon2id (64 MiB, three passes) and AES-256-GCM with a random salt and nonce; restore also accepts older PBKDF2-based Daybook backups. Security depends on a strong, secret passphrase; no software can promise a file is uncrackable.

Speech recognition accuracy and language availability depend on the browser's recognition service, microphone quality, and spoken language. Review and correct dictated text in the diary; perfect transcription cannot be guaranteed.

The hidden Drive app data folder is hidden from normal Drive browsing, but it is **not end-to-end encryption**. Google and anyone with access to the user's Google account may access the underlying data. The visible folder is intentionally empty because Google Drive cannot nest visible folders around appDataFolder files.

## Vercel deployment

The Vercel project is linked to this repository's `main` branch and deploys on push. The build command is `npm run build` and the output directory is `dist`. Production uses `https://daybook-app-s-bb1a.vercel.app`.
