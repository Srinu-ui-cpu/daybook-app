# Daybook

Daybook is a daily notes workspace with a calendar, linked notes, file attachments, search, previous AI chats, voice dictation, multiple Google accounts, and encrypted export/restore. It is built from [p1tasker](https://github.com/Srinu-ui-cpu/p1tasker) as a static React app and deployed at [daybook-app-s-bb1a.vercel.app](https://daybook-app-s-bb1a.vercel.app).

## Features

- Daily diary, calendar navigation, standalone notes, `[[title]]` links and backlinks
- A dashboard with today's task focus, diary excerpt, recent notes/chats, and workspace counts
- Tasks with dates, custom labels, optional reminders, automatic carryover until completion, and a weekly insights page
- Global search over tasks, note bodies, attachment names and extracted text, and previous chats
- Inline attachment cards between diary paragraphs, with image thumbnails, an in-app preview, direct download, and visible transfer progress
- SHA-256 file deduplication: attaching the same bytes again reuses the existing Drive file
- One retrieval layer for Gemini, OpenAI, and Groq BYOK chat, with links to retrieved sources and AI actions inside the diary
- Google sign-in and Drive access; account switching keeps each account's workspace separate, and a trash icon removes a saved connection from this device without deleting Drive data
- A visible, empty `Daybook` folder in My Drive; notes, chats, and attached originals are stored in Google's hidden `appDataFolder`
- Encrypted `.daybook` export containing notes, chats, and original files; restore uploads originals to a different connected Google account
- Browser speech dictation with language selection and a BYOK AI recording fallback; both insert transcribed speech into the diary for review
- Familiar API key formats auto-select Gemini, OpenAI, or Groq; the model picker loads models from that provider's API and links to current pricing
- Local OCR for images and scanned PDF pages, and optional audio transcription through the selected BYOK provider; file descriptions can add context for any format

## Local development

```sh
npm ci
npm run dev
```

`npm run build` runs TypeScript and creates `dist`. `npm run test:drive` checks the upload, download progress, and workspace storage contract with a fake Drive API. `npm run test:auth` checks the server OAuth exchange, encrypted cookie, refresh, and origin protections with a fake Google API. `node scripts/verify-features.mjs` checks task carryover, weekly counts, inline attachment ordering, and deletion-aware workspace merges.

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

Enter a Gemini, OpenAI, or Groq key in Settings. Keys persist on this device, scoped to the connected Google account, and are sent directly to the selected provider. Custom OpenAI-compatible providers are also supported. The app sends retrieved diary, file, task, and chat excerpts to the selected model. Changing models uses the same local retrieval index. Provider policies apply to content sent to them.

The provider model list reflects what its API returns for your key. It does not establish that every model is free: free quotas and billing vary by provider and account. Daybook highlights Gemini 2.5 Flash and Flash-Lite as documented free-tier choices and links to each provider's current pricing or limits. OpenAI API usage is generally billed.

The text index handles plain text, Markdown, CSV, JSON, HTML/XML, text-based PDFs, DOCX, XLSX, and PPTX. Images and scanned PDF pages use browser-based English OCR. Audio can be transcribed when a compatible BYOK provider key is set. Any file can have a user-written description in its preview to make its content available to search and AI. OCR and transcription can make mistakes; some formats, large files, videos, and unsupported languages may need a manual description. The index is stored in the hidden Drive workspace, so it syncs between devices. Large attachments use chunked resumable Drive uploads and streaming SHA-256 hashing. Very large backups may still exceed browser memory. Backup encryption uses Argon2id (64 MiB, three passes) and AES-256-GCM with a random salt and nonce; restore also accepts older PBKDF2-based Daybook backups. Security depends on a strong, secret passphrase; no software can promise a file is uncrackable.

Speech recognition accuracy and language availability depend on the browser's recognition service, microphone quality, and spoken language. Review and correct dictated text in the diary; perfect transcription cannot be guaranteed.

Task reminders use browser notifications while Daybook is open. Browsers do not guarantee an alarm after the tab or browser has been closed; a server-backed push service would be required for that. Weekly task metrics are calculated locally from the Drive workspace, while the optional narrative review calls your BYOK AI provider.

The hidden Drive app data folder is hidden from normal Drive browsing, but it is **not end-to-end encryption**. Google and anyone with access to the user's Google account may access the underlying data. The visible folder is intentionally empty because Google Drive cannot nest visible folders around appDataFolder files.

## Vercel deployment

The Vercel project is linked to this repository's `main` branch and deploys on push. The build command is `npm run build` and the output directory is `dist`. Production uses `https://daybook-app-s-bb1a.vercel.app`.


## Locker, Notebook and reliability upgrade

See [UPGRADE.md](./UPGRADE.md) for one-click browser tools (no script/token), saved BYOK/custom-provider settings, hosted source imports, privacy boundaries and validation.
