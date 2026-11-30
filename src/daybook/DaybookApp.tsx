import { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, parseISO, startOfMonth, startOfWeek, subMonths } from 'date-fns';
import { Account, Attachment, Chat, Note, Workspace, cacheKey, cacheWorkspace, emptyWorkspace, isWorkspaceDirty, loadCached, mergeWorkspaces, searchWorkspace, setWorkspaceDirty, todayKey, workspaceDirtyKey } from './model';
import { clientId, connectGoogle, connectGoogleCode, downloadFile, ensureFolder, forgetServerAccount, hashFile, loadWorkspace, refreshServerAccount, saveBlob, saveWorkspace, serverAuthStatus, uploadFile } from './drive';
import { askLibrary, backlinks, extractText, loadProvider, noteLinks, Provider, ProviderSettings, saveProvider } from './ai';
import { exportBackup, restoreBackup } from './backup';
import './daybook.css';

type Page = 'today' | 'diary' | 'chat' | 'search' | 'settings';

const accountListKey = 'daybook:accounts';
const lastAccountKey = 'daybook:last-account';
const modelDefaults: Record<Provider, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  groq: 'llama-3.3-70b-versatile',
};

function knownAccounts(): { id: string; email: string; name: string }[] {
  try {
    return JSON.parse(localStorage.getItem(accountListKey) || '[]');
  } catch {
    return [];
  }
}

function notifyAccount(account: Account) {
  const accounts = knownAccounts().filter(item => item.id !== account.id);
  localStorage.setItem(accountListKey, JSON.stringify([...accounts, {
    id: account.id,
    email: account.email,
    name: account.name,
  }]));
  localStorage.setItem(lastAccountKey, account.email);
  localStorage.setItem('daybook:last-account-id', account.id);
}

function dateTitle(date: string): string {
  return format(parseISO(date), 'EEEE, MMMM d, yyyy');
}

function TrashIcon() {
  return <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 5.5h13M7 5.5V3.8h6v1.7m-8 0 .8 11h8.4l.8-11M8 8.5v5.5m4-5.5v5.5" /></svg>;
}

async function imageThumbnail(file: File): Promise<string | undefined> {
  if (!file.type.startsWith('image/')) return undefined;
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(96 / image.width, 96 / image.height, 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.7);
  } finally { image.close(); }
}

export default function DaybookApp() {
  const [account, setAccount] = useState<Account | null>(null);
  const [savedAccounts, setSavedAccounts] = useState(knownAccounts);
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace);
  const [page, setPage] = useState<Page>('today');
  const [date, setDate] = useState(todayKey);
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [noteId, setNoteId] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('Connect Google Drive');
  const [now, setNow] = useState(Date.now());
  const [serverMode, setServerMode] = useState(false);
  const [authModeReady, setAuthModeReady] = useState(false);
  const [error, setError] = useState('');
  const [provider, setProvider] = useState<ProviderSettings>(loadProvider);
  const [preview, setPreview] = useState<{ file: Attachment; url: string } | null>(null);
  const [diaryAIResponse, setDiaryAIResponse] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [language, setLanguage] = useState('en-IN');
  const [customLanguage, setCustomLanguage] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [linkTitle, setLinkTitle] = useState('');
  const recognition = useRef<{ stop(): void } | null>(null);
  const workspaceRef = useRef(workspace);
  const voiceNoteId = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveVersion = useRef(0);
  const syncQueue = useRef<Promise<void>>(Promise.resolve());
  const fileInput = useRef<HTMLInputElement>(null);

  const selectedNote = workspace.notes.find(item => item.id === noteId);
  const datedNote = workspace.notes.find(item => item.date === date);
  const activeNote = selectedNote || datedNote;
  const activeChat = workspace.chats.find(item => item.id === chatId) || workspace.chats[0];
  const results = useMemo(() => searchWorkspace(workspace, query), [workspace, query]);
  const recentNotes = [...workspace.notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPage('search');
        document.getElementById('global-search')?.focus();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await serverAuthStatus();
        if (!status.configured || status.clientId !== clientId() || cancelled) return;
        setServerMode(true);
        const id = localStorage.getItem('daybook:last-account-id') || undefined;
        const restored = await refreshServerAccount(id);
        if (restored && !cancelled) await finishConnect(restored);
      } catch { /* A missing or revoked server session leaves the sign-in button available. */ }
      finally { if (!cancelled) setAuthModeReady(true); }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!account?.serverManaged) return;
    const timer = window.setInterval(async () => {
      if (account.expiresAt - Date.now() > 10 * 60_000) return;
      try {
        const refreshed = await refreshServerAccount(account.id);
        if (refreshed) {
          setAccount(current => current?.id === refreshed.id ? { ...current, ...refreshed } : current);
          setNow(Date.now());
        }
      } catch { setStatus('Reconnect Drive to sync'); }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [account?.id, account?.expiresAt, account?.serverManaged]);

  function commit(next: Workspace) {
    if (!account) return;
    const version = ++saveVersion.current;
    workspaceRef.current = next;
    setWorkspace(next);
    const locallySaved = cacheWorkspace(account.id, next);
    if (locallySaved) setWorkspaceDirty(account.id, true);
    else setError('Browser storage is full or unavailable. Keep this page open until Google Drive sync succeeds.');
    setStatus(locallySaved ? 'Saved on this device' : 'Waiting for Google Drive sync');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      syncQueue.current = syncQueue.current.catch(() => undefined).then(async () => {
        if (version !== saveVersion.current) return;
        try {
          setStatus('Syncing…');
          const manifestId = await saveWorkspace(account, next);
          setAccount(current => current?.id === account.id ? { ...current, manifestId } : current);
          if (version === saveVersion.current) {
            setWorkspaceDirty(account.id, false);
            setStatus('Synced to Google Drive');
          }
        } catch (cause) {
          setStatus('Reconnect Drive to sync');
          setError(cause instanceof Error ? cause.message : 'Drive sync failed.');
        }
      });
    }, 700);
  }

  async function finishConnect(nextAccount: Account) {
    const folderId = await ensureFolder(nextAccount);
    const pending = isWorkspaceDirty(nextAccount.id) ? loadCached(nextAccount.id) : null;
    const loaded = await loadWorkspace(nextAccount);
    const workspace = pending ? mergeWorkspaces(loaded.workspace, pending) : loaded.workspace;
    const manifestId = pending
      ? await saveWorkspace({ ...nextAccount, folderId, manifestId: loaded.manifestId }, workspace)
      : loaded.manifestId;
    if (pending) setWorkspaceDirty(nextAccount.id, false);
    const ready = { ...nextAccount, folderId, manifestId };
    notifyAccount(ready);
    setSavedAccounts(knownAccounts());
    setAccount(ready);
    setWorkspace(workspace);
    workspaceRef.current = workspace;
    cacheWorkspace(ready.id, workspace);
    setNow(Date.now());
    setNoteId(null);
    setChatId(null);
    setPage('today');
    setStatus('Synced to Google Drive');
  }

  async function connect(hint?: string) {
    try {
      setError('');
      setStatus('Connecting…');
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // Open Google's account flow while still inside the click gesture.
      const authorize = serverMode ? connectGoogleCode(hint) : connectGoogle(hint);
      const [nextAccount] = await Promise.all([authorize, syncQueue.current.catch(() => undefined)]);
      await finishConnect(nextAccount);
    } catch (cause) {
      setStatus('Drive connection needed');
      setError(cause instanceof Error ? cause.message : 'Could not connect.');
    }
  }

  async function removeAccount(item: { id: string; email: string }) {
    const dirty = isWorkspaceDirty(item.id);
    const message = dirty
      ? `Remove ${item.email} from Daybook on this device? Unsynced local edits for this account will be discarded. Files already in Google Drive stay there.`
      : `Remove ${item.email} from Daybook on this device? Its Google Drive files and diary remain in Drive.`;
    if (!window.confirm(message)) return;
    try {
      setError('');
      if (account?.id === item.id) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        ++saveVersion.current;
        await syncQueue.current.catch(() => undefined);
      }
      if (serverMode) {
        const response = await fetch(`/api/auth?accountId=${encodeURIComponent(item.id)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'XmlHttpRequest' },
        });
        if (!response.ok) throw new Error('Could not remove the saved server session. Try again.');
      }
      forgetServerAccount(item.id);
      localStorage.removeItem(cacheKey(item.id));
      localStorage.removeItem(workspaceDirtyKey(item.id));
      const remaining = knownAccounts().filter(saved => saved.id !== item.id);
      localStorage.setItem(accountListKey, JSON.stringify(remaining));
      const last = remaining.at(-1);
      if (last) {
        localStorage.setItem(lastAccountKey, last.email);
        localStorage.setItem('daybook:last-account-id', last.id);
      } else {
        localStorage.removeItem(lastAccountKey);
        localStorage.removeItem('daybook:last-account-id');
      }
      setSavedAccounts(remaining);
      if (account?.id === item.id) {
        setAccount(null);
        setWorkspace(emptyWorkspace());
        workspaceRef.current = emptyWorkspace();
        setNoteId(null);
        setChatId(null);
        setPage('today');
        setStatus('Connect Google Drive');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove this account.');
    }
  }

  function openDate(nextDate: string) {
    setDate(nextDate);
    setNoteId(null);
    setPage('diary');
  }

  function createNote() {
    const note: Note = {
      id: crypto.randomUUID(),
      title: dateTitle(date),
      date,
      body: '',
      attachments: [],
      updatedAt: new Date().toISOString(),
    };
    commit({ ...workspace, notes: [note, ...workspace.notes], updatedAt: note.updatedAt });
    setNoteId(note.id);
    return note;
  }

  function createFreeNote(title = 'Untitled note') {
    const note: Note = {
      id: crypto.randomUUID(), title, body: '', attachments: [], updatedAt: new Date().toISOString(),
    };
    commit({ ...workspace, notes: [note, ...workspace.notes], updatedAt: note.updatedAt });
    setNoteId(note.id);
    setPage('diary');
    return note;
  }

  function addLink() {
    const title = linkTitle.trim();
    if (!title) return;
    const target = workspace.notes.find(item => item.title.toLocaleLowerCase() === title.toLocaleLowerCase());
    const source = activeNote || {
      id: crypto.randomUUID(), title: dateTitle(date), date, body: '', attachments: [], updatedAt: new Date().toISOString(),
    };
    const updatedAt = new Date().toISOString();
    const updated = { ...source, body: `${source.body}${source.body ? '\n' : ''}[[${title}]]`, updatedAt };
    const notes = workspace.notes.some(item => item.id === source.id)
      ? workspace.notes.map(item => item.id === source.id ? updated : item)
      : [updated, ...workspace.notes];
    if (!target) notes.push({ id: crypto.randomUUID(), title, body: '', attachments: [], updatedAt });
    commit({ ...workspace, notes, updatedAt });
    setNoteId(source.id);
    setLinkTitle('');
  }

  function updateNote(changes: Partial<Note>) {
    const note = activeNote || {
      id: crypto.randomUUID(), title: dateTitle(date), date, body: '', attachments: [], updatedAt: new Date().toISOString(),
    };
    const updatedAt = new Date().toISOString();
    const updated = { ...note, ...changes, updatedAt };
    const renamed = typeof changes.title === 'string' && changes.title.trim() && changes.title !== note.title;
    const mapNote = (item: Note) => {
      const current = item.id === note.id ? updated : item;
      return renamed ? { ...current, body: current.body.replaceAll(`[[${note.title}]]`, `[[${changes.title}]]`) } : current;
    };
    commit({
      ...workspace,
      notes: workspace.notes.some(item => item.id === note.id)
        ? workspace.notes.map(mapNote)
        : [updated, ...workspace.notes],
      updatedAt,
    });
    if (!activeNote) setNoteId(note.id);
  }

  function appendDictation(words: string) {
    const latest = workspaceRef.current;
    const target = latest.notes.find(item => item.id === voiceNoteId.current);
    if (!target) return;
    const updatedAt = new Date().toISOString();
    const updated = { ...target, body: `${target.body}${target.body && !/\s$/.test(target.body) ? ' ' : ''}${words.trim()} `, updatedAt };
    commit({ ...latest, notes: latest.notes.map(item => item.id === target.id ? updated : item), updatedAt });
  }

  async function attachFiles(files: FileList | null) {
    if (!account || !files?.length) return;
    try {
      setError('');
      let note = activeNote || createNote();
      const existing = new Map(workspace.notes.flatMap(item => item.attachments).map(file => [file.hash, file]));
      for (const file of Array.from(files)) {
        setStatus(`Adding ${file.name}…`);
        const hash = await hashFile(file);
        const found = existing.get(hash);
        const attachment = found
          ? { ...found, id: crypto.randomUUID(), name: file.name }
          : await uploadFile(account, file, hash);
        if (!found) {
          attachment.thumbnail = await imageThumbnail(file).catch(() => undefined);
          try {
            setStatus(`Indexing ${file.name}…`);
            attachment.extractedText = await extractText(file, provider);
          } catch (cause) {
            setError(`${file.name} was attached, but text indexing failed: ${cause instanceof Error ? cause.message : 'unknown error'}. Add a description in its preview.`);
          }
          existing.set(hash, attachment);
        }
        note = { ...note, attachments: [...note.attachments, attachment], updatedAt: new Date().toISOString() };
      }
      const current = workspaceRef.current;
      const latestNote = current.notes.find(item => item.id === note.id);
      const merged = { ...note, body: latestNote?.body || note.body, attachments: [...(latestNote?.attachments || []), ...note.attachments.filter(item => !latestNote?.attachments.some(existingFile => existingFile.id === item.id))] };
      const latest = current.notes.some(item => item.id === note.id)
        ? current.notes.map(item => item.id === note.id ? merged : item)
        : [merged, ...current.notes];
      commit({ ...current, notes: latest, updatedAt: note.updatedAt });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Upload failed.');
    }
    if (fileInput.current) fileInput.current.value = '';
  }

  async function openPreview(file: Attachment) {
    if (!account) return;
    try {
      setError('');
      if (preview) URL.revokeObjectURL(preview.url);
      const blob = await downloadFile(account, file);
      setPreview({ file, url: URL.createObjectURL(blob) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not preview file.');
    }
  }

  async function downloadAttachment(file: Attachment) {
    if (!account) return;
    try {
      saveBlob(await downloadFile(account, file), file.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download file.');
    }
  }

  function describeAttachment(file: Attachment, description: string) {
    const current = workspaceRef.current;
    const updatedAt = new Date().toISOString();
    const notes = current.notes.map(note => ({
      ...note,
      attachments: note.attachments.map(item => item.id === file.id ? { ...item, description } : item),
    }));
    commit({ ...current, notes, updatedAt });
    setPreview(value => value?.file.id === file.id ? { ...value, file: { ...value.file, description } } : value);
  }

  async function runDiaryAI(action: 'summarize' | 'connections' | 'rewrite') {
    if (!activeNote?.body.trim()) { setError('Write a diary entry first.'); return; }
    const question = action === 'summarize'
      ? `Summarize my note "${activeNote.title}" and suggest three useful next steps.`
      : action === 'connections'
        ? `Find meaningful connections between my note "${activeNote.title}" and my other notes, files, or chats. Cite the sources.`
        : `Rewrite my note "${activeNote.title}" clearly while preserving my meaning and voice. Return only the improved text.`;
    const chat: Chat = {
      id: crypto.randomUUID(), title: `${action}: ${activeNote.title}`,
      messages: [{ id: crypto.randomUUID(), role: 'user', content: question }],
      updatedAt: new Date().toISOString(),
    };
    try {
      setDiaryAIResponse('Thinking…');
      const reply = await askLibrary(workspaceRef.current, chat, question, provider);
      setDiaryAIResponse(reply.answer);
      const updatedAt = new Date().toISOString();
      const saved = { ...chat, messages: [...chat.messages, { id: crypto.randomUUID(), role: 'assistant' as const, content: reply.answer, sources: reply.sources }], updatedAt };
      const current = workspaceRef.current;
      commit({ ...current, chats: [saved, ...current.chats], updatedAt });
    } catch (cause) {
      setDiaryAIResponse('');
      setError(cause instanceof Error ? cause.message : 'Diary AI failed.');
    }
  }

  function startVoice() {
    const SpeechRecognition = (window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError('Voice typing is unavailable in this browser.');
      return;
    }
    const service = new SpeechRecognition();
    const target = activeNote || createNote();
    voiceNoteId.current = target.id;
    service.lang = language === 'other' ? customLanguage.trim() || 'en-US' : language;
    service.continuous = true;
    service.interimResults = true;
    service.onresult = (event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => {
      let interim = '';
      for (let index = event.resultIndex || 0; index < event.results.length; index++) {
        const result = event.results[index];
        if (result.isFinal) appendDictation(result[0].transcript);
        else interim += result[0].transcript;
      }
      setVoiceDraft(interim.trim());
    };
    service.onerror = (event: { error: string }) => setError(`Voice typing: ${event.error}`);
    service.onend = () => setListening(false);
    service.start();
    recognition.current = service;
    setListening(true);
  }

  function stopVoice() {
    recognition.current?.stop();
    setListening(false);
  }

  function applyVoice() {
    appendDictation(voiceDraft);
    setVoiceDraft('');
  }

  function createChat() {
    const chat: Chat = { id: crypto.randomUUID(), title: 'New chat', messages: [], updatedAt: new Date().toISOString() };
    commit({ ...workspace, chats: [chat, ...workspace.chats], updatedAt: chat.updatedAt });
    setChatId(chat.id);
  }

  async function sendQuestion(question: string) {
    if (!question.trim()) return;
    const chat = activeChat || { id: crypto.randomUUID(), title: question.slice(0, 44), messages: [], updatedAt: new Date().toISOString() };
    const userMessage = { id: crypto.randomUUID(), role: 'user' as const, content: question };
    const pending = { ...chat, title: chat.messages.length ? chat.title : question.slice(0, 44), messages: [...chat.messages, userMessage] };
    const intermediate = { ...workspace, chats: [pending, ...workspace.chats.filter(item => item.id !== chat.id)] };
    setChatId(chat.id);
    commit(intermediate);
    try {
      setStatus('Asking AI…');
      const reply = await askLibrary(intermediate, pending, question, provider);
      const finished = {
        ...pending,
        messages: [...pending.messages, { id: crypto.randomUUID(), role: 'assistant' as const, content: reply.answer, sources: reply.sources }],
        updatedAt: new Date().toISOString(),
      };
      const current = workspaceRef.current;
      commit({ ...current, chats: [finished, ...current.chats.filter(item => item.id !== chat.id)], updatedAt: finished.updatedAt });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'AI request failed.');
    }
  }

  async function makeBackup() {
    if (!account) return;
    try {
      setStatus('Preparing backup…');
      await exportBackup(account, workspace, passphrase);
      setStatus('Encrypted backup downloaded');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Backup failed.');
    }
  }

  async function importBackup() {
    if (!account || !restoreFile) return;
    try {
      setStatus('Restoring to Google Drive…');
      const restored = await restoreBackup(account, restoreFile, passphrase, workspace);
      const manifestId = await saveWorkspace(account, restored);
      setAccount({ ...account, manifestId });
      setWorkspace(restored);
      cacheWorkspace(account.id, restored);
      setStatus('Backup restored and synced');
      setRestoreFile(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Restore failed.');
    }
  }

  const monthDays = eachDayOfInterval({
    start: startOfWeek(startOfMonth(month), { weekStartsOn: 1 }),
    end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }),
  });

  return (
    <div className="daybook">
      <aside className="rail">
        <div className="brand">❧ Daybook</div>
        <nav aria-label="Main navigation">
          {([
            ['today', 'Today', '▦'],
            ['diary', 'Diary', '▤'],
            ['chat', 'AI Chat', '✧'],
            ['search', 'Search', '⌕'],
            ['settings', 'Settings', '⚙'],
          ] as [Page, string, string][]).map(([value, label, icon]) =>
            <button key={value} className={page === value ? 'selected' : ''} onClick={() => setPage(value)}>
              <span aria-hidden="true">{icon}</span>{label}
            </button>
          )}
        </nav>
        <div className="rail-footer">
          <span>{account?.email || 'Google Drive not connected'}</span>
          <small>{account && account.expiresAt <= now ? 'Drive session expired — reconnect to sync' : status}</small>
        </div>
      </aside>
      <main className="content">
        {error && <div className="alert" role="alert">{error}<button onClick={() => setError('')}>Close</button></div>}
        {account && account.expiresAt - now < 5 * 60_000 && !account.serverManaged && <div className="session-banner" role="status"><span>{account.expiresAt <= now ? 'Drive access expired. Your diary edits are saved on this device until you reconnect.' : 'Drive access expires soon. Renew it to keep syncing.'}</span><button className="quiet" onClick={() => connect(account.email)}>Renew Drive access</button></div>}
        {!account && page !== 'settings' && <section className="welcome">
          <p className="eyebrow">Your own daily workspace</p>
          <h1>A place for every day.</h1>
          <p>Write, find, and connect your notes, files, and conversations.</p>
          <button className="primary" disabled={!authModeReady} onClick={() => connect(localStorage.getItem(lastAccountKey) || undefined)}>{localStorage.getItem(lastAccountKey) ? `Continue as ${localStorage.getItem(lastAccountKey)}` : 'Continue with Google & Drive'}</button>
          <p className="hint">Daybook asks for Drive access during sign-in to save your diary and files. Google remembers permissions you approve.</p>
          {savedAccounts.length > 0 && <div className="known-accounts">
            <h3>Reconnect an account</h3>
            {savedAccounts.map(item => <div className="account-entry" key={item.id}><button className="account-select" onClick={() => connect(item.email)}>{item.email}</button><button className="account-remove" aria-label={`Remove ${item.email} from Daybook`} title={`Remove ${item.email}`} onClick={() => removeAccount(item)}><TrashIcon /></button></div>)}
          </div>}
          <button className="text-button" onClick={() => setPage('settings')}>Google setup and settings</button>
        </section>}
        {account && page === 'today' && <section>
          <p className="eyebrow">Today</p>
          <h1>{dateTitle(todayKey())}</h1>
          <button className="primary" onClick={() => openDate(todayKey())}>Open today’s diary →</button>
          <div className="dashboard-grid">
            <article className="paper-card">
              <h2>Today’s note</h2>
              <p>{workspace.notes.find(item => item.date === todayKey())?.body.slice(0, 220) || 'Begin with a thought, a plan, or a memory.'}</p>
            </article>
            <article className="paper-card">
              <h2>Recent notes</h2>
              {recentNotes.map(note => <button className="list-row" key={note.id} onClick={() => { setNoteId(note.id); setDate(note.date || todayKey()); setPage('diary'); }}>{note.title}<span>→</span></button>)}
            </article>
            <article className="paper-card">
              <h2>Recent chats</h2>
              {workspace.chats.slice(0, 5).map(chat => <button className="list-row" key={chat.id} onClick={() => { setChatId(chat.id); setPage('chat'); }}>{chat.title}<span>→</span></button>)}
            </article>
          </div>
        </section>}
        {account && page === 'diary' && <section>
          <div className="heading-row">
            <div><p className="eyebrow">Diary</p><h1>{activeNote?.title || dateTitle(date)}</h1></div>
            <div className="heading-actions"><button className="quiet" onClick={() => openDate(todayKey())}>Today</button><button className="primary" onClick={() => createFreeNote()}>＋ New note</button></div>
          </div>
          <div className="diary-grid">
            <div className="calendar paper-card">
              <div className="calendar-top"><button onClick={() => setMonth(subMonths(month, 1))}>‹</button><h2>{format(month, 'MMMM yyyy')}</h2><button onClick={() => setMonth(addMonths(month, 1))}>›</button></div>
              <div className="calendar-days">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => <b key={day}>{day}</b>)}
                {monthDays.map(day => {
                  const key = format(day, 'yyyy-MM-dd');
                  return <button key={key} className={key === date ? 'current' : ''} onClick={() => openDate(key)}>{format(day, 'd')}{workspace.notes.some(note => note.date === key) && <i />}</button>;
                })}
              </div>
              <button className="quiet" onClick={() => openDate(todayKey())}>Go to today</button>
            </div>
            <div className="editor paper-card">
              {activeNote && <><label className="field-label" htmlFor="note-title">Title</label><input className="title-input" id="note-title" value={activeNote.title} onChange={event => updateNote({ title: event.target.value })} /></>}
              <label className="field-label" htmlFor="note-body">Daily entry</label>
              <textarea id="note-body" placeholder="What’s on your mind?" value={activeNote?.body || ''} onChange={event => updateNote({ body: event.target.value })} />
              <div className="editor-actions">
                <input ref={fileInput} type="file" multiple hidden onChange={event => attachFiles(event.target.files)} />
                <button className="quiet" onClick={() => fileInput.current?.click()}>＋ Attach files</button>
                <select aria-label="Dictation language" value={language} onChange={event => setLanguage(event.target.value)}>
                  <option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option><option value="te-IN">Telugu</option><option value="en-US">English (US)</option><option value="es-ES">Spanish</option><option value="fr-FR">French</option><option value="de-DE">German</option><option value="ja-JP">Japanese</option><option value="ar-SA">Arabic</option><option value="other">Other language</option>
                </select>
                {language === 'other' && <input className="locale-input" aria-label="Language code" placeholder="Language code, e.g. ta-IN" value={customLanguage} onChange={event => setCustomLanguage(event.target.value)} />}
                <button className="quiet" onClick={listening ? stopVoice : startVoice}>{listening ? '■ Stop voice typing' : '● Voice typing'}</button>
              </div>
              <div className="diary-ai-actions"><span>AI for this entry</span><button className="quiet" onClick={() => runDiaryAI('summarize')}>Summarize</button><button className="quiet" onClick={() => runDiaryAI('connections')}>Find connections</button><button className="quiet" onClick={() => runDiaryAI('rewrite')}>Improve writing</button></div>
              {diaryAIResponse && <div className="diary-ai-result"><strong>AI response</strong><p>{diaryAIResponse}</p><button className="quiet" onClick={() => updateNote({ body: `${activeNote?.body || ''}\n\n${diaryAIResponse}` })}>Add to note</button></div>}
              {voiceDraft && <div className="voice-review"><strong>Live transcript</strong><p>Final phrases enter your diary automatically. Correct any words in the editor.</p><textarea value={voiceDraft} onChange={event => setVoiceDraft(event.target.value)} /><button className="primary" onClick={applyVoice}>Insert remaining words</button><button className="quiet" onClick={() => setVoiceDraft('')}>Discard</button></div>}
              <div className="attachments">
                {activeNote?.attachments.map(file => <button key={file.id} className="attachment" onClick={() => openPreview(file)}>{file.thumbnail ? <img src={file.thumbnail} alt="" /> : <b aria-hidden="true">▧</b>}<span>{file.name}<small>{(file.size / 1024).toFixed(0)} KB</small></span></button>)}
              </div>
              <div className="links"><h3>Links and backlinks</h3>
                <p>Type [[Note title]] in your diary to connect notes.</p>
                <div className="link-form"><input value={linkTitle} onChange={event => setLinkTitle(event.target.value)} placeholder="Link an idea, person, or note" onKeyDown={event => { if (event.key === 'Enter') addLink(); }} /><button className="quiet" onClick={addLink}>Add link</button></div>
                {activeNote && noteLinks(activeNote, workspace).map(note => <button key={note.id} onClick={() => { setNoteId(note.id); setDate(note.date || date); }}>↗ {note.title}</button>)}
                {activeNote && backlinks(activeNote, workspace).map(note => <button key={note.id} onClick={() => { setNoteId(note.id); setDate(note.date || date); }}>↩ {note.title}</button>)}
              </div>
            </div>
          </div>
        </section>}
        {account && page === 'chat' && <section className="chat-page">
          <div className="chat-list paper-card"><button className="primary" onClick={createChat}>＋ New chat</button>{workspace.chats.map(chat => <button className={chat.id === activeChat?.id ? 'list-row active' : 'list-row'} key={chat.id} onClick={() => setChatId(chat.id)}>{chat.title}</button>)}</div>
          <div className="chat-main paper-card"><div className="heading-row"><div><p className="eyebrow">AI Chat</p><h1>{activeChat?.title || 'Ask across your library'}</h1></div><span>{provider.provider}</span></div>
            <p className="hint">Your indexed notes, file text, and chats are searched for every model. Replies show the sources sent as context.</p>
            <div className="messages">{activeChat?.messages.map(message => <article className={message.role} key={message.id}><p>{message.content}</p>{message.sources?.map((source, index) => <button key={index} className="source" onClick={() => { if (source.noteId) { const note = workspace.notes.find(item => item.id === source.noteId); setNoteId(source.noteId); setDate(note?.date || todayKey()); setPage('diary'); } else if (source.chatId) setChatId(source.chatId); }}>{source.label}</button>)}</article>)}</div>
            <form onSubmit={event => { event.preventDefault(); const form = event.currentTarget; const input = form.elements.namedItem('question') as HTMLTextAreaElement; const question = input.value; input.value = ''; sendQuestion(question); }}><textarea name="question" placeholder="Ask about your diary, files, and chats" /><button className="primary" type="submit">Send</button></form>
          </div>
        </section>}
        {account && page === 'search' && <section><p className="eyebrow">Find anything</p><h1>Search your workspace</h1><input id="global-search" className="search-input" autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Search notes, files, and chats" /><div className="search-results">{results.map(result => <button className="list-row paper-card" key={result.kind + result.id} onClick={() => { if (result.kind === 'note') { setNoteId(result.id); setDate(result.date || todayKey()); setPage('diary'); } else if (result.kind === 'file' && result.attachment) { const parent = workspace.notes.find(note => note.attachments.some(file => file.id === result.attachment?.id)); setNoteId(parent?.id || null); setDate(parent?.date || todayKey()); setPage('diary'); openPreview(result.attachment); } else { setChatId(result.id); setPage('chat'); } }}><span><small>{result.kind} {result.date || ''}</small><strong>{result.label}</strong><em>{result.excerpt}</em></span><span>→</span></button>)}</div></section>}
        {page === 'settings' && <section><p className="eyebrow">Settings</p><h1>Accounts, AI & backup</h1>
          <div className="settings-grid">
            <article className="paper-card"><h2>Google Drive</h2><p>Connect each account to its own private workspace. Your diary and files stay in that account’s Drive.</p><button className="primary" onClick={() => connect()}>{account ? 'Add Google account' : 'Connect Google'}</button>{savedAccounts.map(item => <div className="account-entry" key={item.id}><button className="account-select" onClick={() => connect(item.email)}>{item.email}<span>{account?.id === item.id ? 'Active' : 'Connect'}</span></button><button className="account-remove" aria-label={`Remove ${item.email} from Daybook`} title={`Remove ${item.email}`} onClick={() => removeAccount(item)}><TrashIcon /></button></div>)}{account?.folderId && <a href={`https://drive.google.com/drive/folders/${account.folderId}`} target="_blank" rel="noreferrer">Open visible Daybook folder ↗</a>}<p className="hint">Removing an account here disconnects it from this device. Its Drive data remains available when you connect it again.</p></article>
            <article className="paper-card"><h2>AI provider</h2><p>Your key stays in this browser session.</p><select value={provider.provider} onChange={event => { const next = { provider: event.target.value as Provider, key: '', model: modelDefaults[event.target.value as Provider] }; setProvider(next); saveProvider(next); }}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option><option value="groq">Groq</option></select><label className="field-label" htmlFor="api-key">API key</label><input id="api-key" type="password" value={provider.key} onChange={event => { const next = { ...provider, key: event.target.value }; setProvider(next); saveProvider(next); }} /><label className="field-label" htmlFor="model">Model</label><input id="model" value={provider.model} onChange={event => { const next = { ...provider, model: event.target.value }; setProvider(next); saveProvider(next); }} /><button className="quiet" onClick={() => { const next = { ...provider, key: '' }; setProvider(next); saveProvider(next); }}>Remove key</button></article>
            <article className="paper-card"><h2>Encrypted backup</h2><p>Download your notes, chats, links, and original files. Restore them to the connected account.</p><label className="field-label" htmlFor="passphrase">Backup passphrase</label><input id="passphrase" type="password" value={passphrase} onChange={event => setPassphrase(event.target.value)} /><button className="primary" disabled={!account} onClick={makeBackup}>Download encrypted backup</button><label className="field-label" htmlFor="restore-file">Restore backup file</label><input id="restore-file" type="file" accept=".daybook" onChange={event => setRestoreFile(event.target.files?.[0] || null)} /><button className="quiet" disabled={!account || !restoreFile} onClick={importBackup}>Restore into {account?.email || 'connected account'}</button></article>
          </div>
        </section>}
      </main>
      {preview && <div className="preview-backdrop" role="dialog" aria-modal="true" aria-label={preview.file.name}><div className="preview-dialog"><div className="preview-top"><strong>{preview.file.name}</strong><div><button className="primary" onClick={() => downloadAttachment(preview.file)}>↓ Download</button><button className="quiet" onClick={() => { URL.revokeObjectURL(preview.url); setPreview(null); }}>Close</button></div></div><div className="preview-body">{preview.file.mime.startsWith('image/') ? <img src={preview.url} alt={preview.file.name} /> : preview.file.mime === 'application/pdf' ? <iframe src={preview.url} title={preview.file.name} /> : preview.file.mime.startsWith('text/') ? <iframe src={preview.url} title={preview.file.name} /> : <p>Preview unavailable for this file type. Use Download to save the original.</p>}</div><div className="preview-knowledge"><label htmlFor="file-description">Knowledge for AI and search</label><textarea id="file-description" placeholder="Add a description or transcript for files that cannot be read automatically" value={preview.file.description || ''} onChange={event => describeAttachment(preview.file, event.target.value)} /></div></div></div>}
    </div>
  );
}
