# Diary-focused Daybook

Notebook and its hosted import service have been removed. Existing legacy notebook data remains recoverable through encrypted backups; existing Drive files are not erased by removing the feature.

- Every dated diary entry appears at the top, with previous/next navigation and delete controls.
- Live voice shows provisional words directly in the editor, commits final phrases once, and resumes supported browser recognition sessions. Working on-device Whisper recording remains available as a fallback. Microphone permission and recognition accuracy depend on the browser; perfect transcription cannot be promised.
- Diary translation accepts any target language supported by the selected BYOK model. Translation and grammar correction display a result without overwriting the original until Replace diary text is clicked.
- AI responses render Markdown safely as headings, lists, bold text and tables, with selectable paper backgrounds. Outputs can be named, saved in Drive, reopened from the side history and deleted. Weekly insights and suggestions have the same result library. Saved chat answers appear under All saved AI results.
- Search supports date ranges and text, chat, image, PDF, Excel/spreadsheet, document, audio, video, task and saved-result categories.
- Chat sessions, prompts with their replies, and individual replies can be deleted. Deletion records prevent stale sync from restoring them.
- Locker moves clear saved AI results and drafts that could contain excerpts. Locker data remains excluded from AI and search.

BYOK keys remain saved per Google account on this browser. Custom OpenAI-compatible providers remain supported. Keys are not included in Drive data or backups.

Validation: production build now uses tsc -b for real project type checking. Run npm run test:auth, test:drive, test:features, test:private, test:backup, test:browser and test:diary. scripts/ui-smoke.cjs exercises the UI with mocked Google/provider services and speech events; microphone recognition accuracy is not established by those mocks.
