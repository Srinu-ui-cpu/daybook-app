# Daybook upgrade

## What changed

- Provider requests retry temporary 429/5xx errors up to three times with backoff, honor Retry-After, retain failed prompts, and show actionable errors. OpenAI dictation uses `gpt-4o-mini-transcribe` instead of the invalid `gpt-transcribe` identifier. Browser microphone errors explain the required permission or alternative.
- Diary dates have a grid and list of all their entries. **Entry for this day** adds another dated note; **Undated note** creates an independent note.
- AI chat includes Copy, Edit prompt and Reuse prompt. Editing replaces the edited prompt and the replies following it. Concurrent sends are prevented.
- Suggestions cite ordinary library evidence, acknowledge uncertainty and offer small next steps. They do not read the locker.
- Notebook stores each notebook in its own visible `CUSTOM NOTEBOOKS/<title>` Drive folder. Files and link transcripts are placed there. Source deletion and notebook deletion move their Drive items to Trash. External changes made directly in Drive are not watched in real time.
- Notebook reads TXT/Markdown/CSV/JSON, PDF including scanned pages, DOCX, XLSX, PPTX, images, and audio. Legacy binary DOC/XLS and protected/interactive websites may need conversion or a manual transcript. Notebook extraction has no character truncation; Ask selects passages, while Analyze all content processes every text chunk sequentially and consolidates findings. Large analyses can consume substantial provider quota.
- YouTube playlists expand without an app-imposed item-count cap. Captions are preferred; missing captions fall back to downloaded audio and local transcription. Unavailable/private/blocked videos fail visibly. Completed imports remain saved and are skipped on retry. YouTube access restrictions still apply.

## Browser tools — no installation required

The deployed site runs Whisper tiny speech transcription and optional MiniLM int8 search preprocessing in a Web Worker using ONNX Runtime Web. Open **Notebook → On-device tools → Enable on-device tools**. First use downloads the speech model; future use can reuse browser-cached files. No PowerShell, Python installation, localhost service or connection token is needed. The former `local-helper` directory remains only as an optional developer tool and is excluded from Vercel deployment.

Select the spoken language before transcription. The browser library does not auto-detect it reliably; English is the default. Translation produces English text. Diary dictation can use **On-device Whisper (no setup)**, including when native browser speech recognition is unavailable. A compatible modern browser with WebAssembly and Workers is required. Android, Windows, Linux and macOS are supported through browser capabilities; this does not promise support for every device, browser or audio codec. Processing runs while the page is open; it is not an operating-system daemon.

The models process data on the visitor's device. The app keeps one model active at a time, uses one WASM thread, and serializes inference jobs. Speech uses 30-second inference windows, but browser media decoding still allocates PCM storage. Files over 40 MB or recordings over 30 minutes must be split. Long files without readable duration metadata may need conversion to WAV/MP3. These constraints protect typical devices; no fixed peak-RAM guarantee is claimed.

Website and YouTube imports use the authenticated Vercel `/api/sources` endpoint. Playlists are expanded in pages without a total-item cap. Captions are preferred; when an accessible audio stream exists, signed per-user tickets relay audio in chunks of at most 1 MB for browser transcription. Google sessions are verified for Daybook's OAuth client. Private addresses, redirects to private networks and invalid/expired/cross-user audio tickets are rejected. Public sites and YouTube can still restrict access or impose rate limits.

## BYOK and custom providers

Each visitor enters their own key in Settings. Keys and selected models persist in local browser storage scoped to the connected Google account; they are not stored in the Drive workspace or sent to the source importer. Separate provider profiles retain each provider's settings. Existing session-only keys migrate on the next account connection. **Remove key**, **Remove all saved keys**, and removing an account erase the relevant saved credentials. Browser storage can be cleared or restricted by the user/browser, and storage failures are reported.

**Custom (OpenAI-compatible)** supports an API base URL, key and model, with model discovery at `/models` and generation at `/chat/completions`. HTTPS is required except for localhost. The custom server must permit browser CORS requests from Daybook. Explicit custom selection is preserved even for keys starting with `sk-`. Saved keys are accessible to scripts running on this origin and anyone with access to this browser profile, so avoid saving them on shared devices. Uploaded HTML/text previews run in sandboxed frames to prevent their scripts from reading app storage. No owner/shared AI key is required or introduced.

## Locker privacy and recovery

The locker uses PBKDF2-SHA256 with 600,000 iterations, a random salt, AES-256-GCM and a fresh nonce on each save. The PIN must contain at least eight digits; longer is safer. PINs and unlocked text stay in memory. A hidden tab, navigation away, or five minutes without interaction locks the view. Unsaved private-editor changes are discarded when it locks; use Save encrypted before leaving.

Moving a diary entry encrypts its body, metadata and copied attachments. The encrypted Drive manifest is saved before unreferenced plaintext attachment originals are deleted. Shared originals stay available to the ordinary notes that still reference them. Existing chats are cleared with deletion tombstones to remove cached excerpts. Nothing can retract content sent to an AI provider before it was locked; other ordinary notes that repeat that content remain ordinary notes. Previously downloaded backups and offline copies on other devices are not remotely erased.

Locker content is absent from search, backlinks, suggestions, notebooks and AI context. Encrypted blobs are included in encrypted backups. There is no PIN recovery. Short numeric PINs remain susceptible to offline guessing; this is not a hardware-backed vault. A malicious browser extension or compromised application running while unlocked can access plaintext.

Every existing-manifest save reads and merges current Drive state and uses an ETag precondition when Drive supplies one. Locker revision ancestry prevents silently overwriting divergent encrypted edits from two devices: sync stops with a conflict message, retaining this device's cached version and the remote version. Export a backup before reconciling. Backup restore refuses to overwrite a different existing locker; restore into an empty workspace instead.

## Local model research and selection

The [layaForWeb README](https://github.com/vishalmysore/layaForWeb) documents a 421M-parameter English decision encoder, typed choice/score/yes-no outputs, roughly 512 input tokens, and web builds around 290 MB (q4e8) and 440 MB (q8e8). These download sizes do not establish browser working memory. Laya does not generate a chat answer, translate arbitrary documents or transcribe audio. The stated 300–600 MB RAM estimate was not verified on this device. NanoJev, Kev and Rizzo Flow were not benchmarked here; no claim that one model is universally best is justified.

For Daybook's actual information-transfer problem, the implemented optional model is [all-MiniLM-L6-v2 ONNX int8](https://huggingface.co/Xenova/all-MiniLM-L6-v2), a much smaller sentence encoder used to rank relevant passages locally before cloud generation. It is a retrieval preprocessor, not a drop-in implementation of Laya's typed decisions. [Sentence Transformers](https://www.sbert.net/docs/sentence_transformer/pretrained_models.html) describes MiniLM as a speed-oriented model; retrieval quality must still be judged on the user's data. Local BM25-style ranking provides a zero-download fallback. The browser speech model is [Whisper tiny ONNX](https://huggingface.co/onnx-community/whisper-tiny), separate from the text encoder. The earlier Python developer tool used faster-whisper.

The application's existing bring-your-own-key design remains: Gemini, OpenAI or Groq generation uses the user's configured provider key. No Codex or OpenAI account credential is embedded or supplied by this upgrade. Provider capacity failures cannot be eliminated by application code; see [Google's troubleshooting guide](https://ai.google.dev/gemini-api/docs/troubleshooting).

## Verification

Run `npm run build`, `npm run test:auth`, `npm run test:drive`, `npm run test:features`, `npm run test:private`, and `npm run test:backup`. After installing helper dependencies, run `local-helper/.venv/Scripts/python.exe local-helper/verify_helper.py`.

`scripts/ui-smoke.cjs` is a Playwright CLI scenario with mocked OAuth, Drive and AI. It checks daily note multiplicity, encrypted move, PIN rejection/unlock, a canary excluded from all outgoing AI requests, suggestions, chat editing, notebook upload and mobile overflow. It does not claim to verify real Google consent or live provider billing. On the verification computer, real Whisper inference accurately transcribed a generated English recording; a warm repeat took 2.6 seconds. That is a small functional smoke check, not a broad speech benchmark or a peak-RAM measurement. The real MiniLM int8 model ranked a sleep passage ahead of unrelated gardening/baking text.

Real website extraction and YouTube video-link expansion also passed. A live YouTube caption request returned HTTP 429, so full live caption ingestion could not be certified; no repeated requests were made after that rate limit. The app reports this failure and keeps completed imports. The helper installs yt-dlp's official EJS dependencies and enables Node for the JavaScript challenges documented in the [yt-dlp setup guide](https://github.com/yt-dlp/yt-dlp/wiki/EJS).

## Browser release verification

`npm run test:browser` checks persistent/scoped keys, migration, key removal and custom endpoint validation. `python scripts/verify-hosted-sources.py` checks URL isolation, playlist paging and signed audio tickets. Playwright CLI scenarios `scripts/ui-smoke.cjs` followed by `scripts/ui-web-features.cjs` validate the interface with mocked Google/provider/source services, including a custom key surviving cleared session storage and reload. Real Chromium tests also ran MiniLM ranking and Whisper tiny transcription of a generated English recording without any local server or token. Other operating systems and mobile hardware were not directly tested.
