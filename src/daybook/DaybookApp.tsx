import { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, parseISO, startOfMonth, startOfWeek, subMonths } from 'date-fns';
import { Account, Attachment, Chat, Note, Task, Workspace, cacheKey, cacheWorkspace, emptyWorkspace, isWorkspaceDirty, loadCached, mergeWorkspaces, searchWorkspace, setWorkspaceDirty, todayKey, workspaceDirtyKey } from './model';
import { clientId, connectGoogle, connectGoogleCode, downloadFile, ensureFolder, forgetServerAccount, hashFile, loadWorkspace, refreshServerAccount, saveBlob, saveWorkspace, serverAuthStatus, uploadFile } from './drive';
import { askLibrary, backlinks, extractText, loadProvider, noteLinks, Provider, ProviderSettings, providerForKey, saveProvider, transcribeAudio } from './ai';
import { exportBackup, restoreBackup } from './backup';
import { carriedTasks, insertAttachment, splitEntry, updateEntryPart, weekStats } from './features';
import './daybook.css';
import LockerPage from './LockerPage';
import NotebookPage from './NotebookPage';
import { localTranscribe } from './local';
import { loadProviderProfile, providerEndpoint, clearProviders } from './providers';

type Page = 'today' | 'tasks' | 'insights' | 'diary' | 'chat' | 'search' | 'settings' | 'locker' | 'notebook' | 'suggestions';

const accountListKey = 'daybook:accounts';
const lastAccountKey = 'daybook:last-account';
const modelDefaults: Record<Provider, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  groq: 'llama-3.3-70b-versatile',
  custom: '',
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
  const accountRef = useRef<Account | null>(account);
  accountRef.current = account;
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
  const [preview, setPreview] = useState<{ file: Attachment; url: string; blob: Blob } | null>(null);
  const [diaryAIResponse, setDiaryAIResponse] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [language, setLanguage] = useState('en-IN');
  const [customLanguage, setCustomLanguage] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState('Preparing on-device speech…');
  useEffect(() => { const listener = (event: Event) => setDeviceStatus((event as CustomEvent<string>).detail); window.addEventListener('daybook-inference', listener); return () => window.removeEventListener('daybook-inference', listener); }, []);
  const [voiceMode, setVoiceMode] = useState<'browser' | 'ai' | 'local'>('browser');
  const [pendingLockerId, setPendingLockerId] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const chatInFlight = useRef(false);
  const [suggestions, setSuggestions] = useState('');
  const [suggestionsBusy, setSuggestionsBusy] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [transfer, setTransfer] = useState<{ kind: string; name: string; loaded?: number; total?: number } | null>(null);
  const [toast, setToast] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDate, setTaskDate] = useState(todayKey);
  const [taskLabel, setTaskLabel] = useState('work');
  const [taskReminder, setTaskReminder] = useState('');
  const [insight, setInsight] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [modelStatus, setModelStatus] = useState('');
  const [linkTitle, setLinkTitle] = useState('');
  const recognition = useRef<{ stop(): void } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recordingChunks = useRef<Blob[]>([]);
  const editCursor = useRef<number | null>(null);
  const notifiedReminders = useRef(new Set<string>());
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
  const dueTasks = carriedTasks(workspace.tasks || [], todayKey());
  const stats = weekStats(workspace.tasks || [], todayKey());

  useEffect(() => { editCursor.current = null; }, [activeNote?.id]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    for (const task of workspace.tasks || []) {
      if (!task.reminderAt || task.completedAt || notifiedReminders.current.has(task.id)) continue;
      if (new Date(task.reminderAt).getTime() > now || now - new Date(task.reminderAt).getTime() > 24 * 60 * 60_000) continue;
      notifiedReminders.current.add(task.id);
      setToast(`Reminder: ${task.title}`);
      if ('Notification' in window && Notification.permission === 'granted') new Notification(`Daybook reminder: ${task.title}`, { body: task.label });
    }
  }, [workspace.tasks, now]);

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
    if (!account || accountRef.current?.id !== account.id) throw new Error('Account changed. This operation was stopped to keep workspaces separate.');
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
          const manifestId = await saveWorkspace(account, next, merged => { if (version === saveVersion.current && accountRef.current?.id === account.id) { setWorkspace(merged); workspaceRef.current = merged; cacheWorkspace(account.id, merged); } });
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

  async function persistPrivate(next: Workspace) {
    if (!account) throw new Error('Reconnect your account first.');
    commit(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    await syncQueue.current.catch(() => undefined);
    if (accountRef.current?.id !== account.id) throw new Error('Account changed. Reopen the original account to finish syncing.');
    const current = workspaceRef.current;
    const version = saveVersion.current;
    let persisted = current;
    const manifestId = await saveWorkspace(account, current, merged => { persisted = merged; if (version === saveVersion.current && accountRef.current?.id === account.id) { setWorkspace(merged); workspaceRef.current = merged; cacheWorkspace(account.id, merged); } });
    setAccount(value => value?.id === account.id ? { ...value, manifestId } : value);
    if (saveVersion.current === version && accountRef.current?.id === account.id) { setWorkspaceDirty(account.id, false); setStatus('Encrypted locker synced'); }
    return persisted;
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
    setProvider(loadProvider(ready.id));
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
      clearProviders(item.id);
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
        setProvider({ provider: 'gemini', key: '', model: modelDefaults.gemini });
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

  function addTask(event: React.FormEvent) {
    event.preventDefault();
    if (!taskTitle.trim()) return;
    const updatedAt = new Date().toISOString();
    const task: Task = { id: crypto.randomUUID(), title: taskTitle.trim(), date: taskDate, label: taskLabel.trim() || 'personal', createdAt: updatedAt, updatedAt,
      reminderAt: taskReminder ? new Date(taskReminder).toISOString() : undefined };
    const current = workspaceRef.current;
    commit({ ...current, tasks: [task, ...(current.tasks || [])], updatedAt });
    setTaskTitle('');
    setTaskReminder('');
    setToast('Task added');
    if (task.reminderAt && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  }

  function updateTask(id: string, changes: Partial<Task>) {
    const current = workspaceRef.current;
    const updatedAt = new Date().toISOString();
    commit({ ...current, tasks: (current.tasks || []).map(task => task.id === id ? { ...task, ...changes, updatedAt } : task), updatedAt });
  }

  async function generateInsight() {
    const today = todayKey();
    const recent = (workspace.tasks || []).filter(task => task.date >= format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd') && task.date <= today);
    const question = `Give a brief weekly review using these exact task facts. Planned this week: ${stats.planned}; completed this week: ${stats.completed}; carried from earlier: ${stats.carried}. Tasks: ${recent.map(task => `${task.title} (${task.label}, ${task.completedAt ? 'done' : 'open'})`).join('; ') || 'none'}. Mention patterns and suggest two realistic next steps. Do not invent results.`;
    const chat: Chat = { id: crypto.randomUUID(), title: 'Weekly insights', messages: [], updatedAt: new Date().toISOString() };
    try {
      setInsight('Reviewing your week…');
      const reply = await askLibrary(workspaceRef.current, chat, question, provider);
      setInsight(reply.answer);
    } catch (cause) {
      setInsight('');
      setError(cause instanceof Error ? cause.message : 'Could not generate insights.');
    }
  }

  function persistProvider(next: ProviderSettings) {
    try { saveProvider(next, account?.id); }
    catch { setError('Your key works for this page, but browser storage is unavailable. It could not be saved for your next visit.'); }
  }

  async function discoverModels(settings: ProviderSettings) {
    if (!settings.key.trim()) { setModels([]); setModelStatus('Add a key to load models available to this account.'); return; }
    setModelStatus('Checking provider and loading models…');
    try {
      const url = settings.provider === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000' : providerEndpoint(settings, 'models');
      const response = await fetch(url, { headers: settings.provider === 'gemini' ? { 'x-goog-api-key': settings.key } : { Authorization: `Bearer ${settings.key}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'The provider rejected this key.');
      const list: string[] = settings.provider === 'gemini'
        ? (data.models || []).filter((item: { supportedGenerationMethods?: string[]; name: string }) => item.supportedGenerationMethods?.includes('generateContent') && item.name.startsWith('models/gemini-')).map((item: { name: string }) => item.name.replace('models/', ''))
        : (data.data || []).filter((item: { id: string }) => settings.provider === 'groq' ? !/whisper|orpheus|guard|tts|embed|vision/i.test(item.id) : settings.provider === 'custom' || /^gpt-|^o\d|^chatgpt-/i.test(item.id)).map((item: { id: string }) => item.id);
      setModels([...new Set(list)].sort());
      setModelStatus(`${list.length} models returned by ${settings.provider}. Gemini 2.5 Flash and Flash-Lite have documented free tiers; Groq free-plan access depends on your account. OpenAI API models are generally billed.`);
    } catch (cause) {
      setModels([]);
      setModelStatus(cause instanceof Error ? cause.message : 'Could not list models.');
    }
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
    const totalFiles = files.length;
    try {
      setError('');
      let note = activeNote || createNote();
      let insertion = editCursor.current ?? note.body.length;
      const existing = new Map(workspace.notes.flatMap(item => item.attachments).map(file => [file.hash, file]));
      for (const [index, file] of Array.from(files).entries()) {
        setTransfer({ kind: `Preparing ${index + 1} of ${totalFiles}`, name: file.name, loaded: 0, total: file.size });
        setStatus(`Adding ${file.name}…`);
        const hash = await hashFile(file);
        const found = existing.get(hash);
        const attachment = found
          ? { ...found, id: crypto.randomUUID(), name: file.name }
          : await uploadFile(account, file, hash, (loaded, total) => setTransfer({ kind: `Uploading ${index + 1} of ${totalFiles}`, name: file.name, loaded, total }));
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
        const current = workspaceRef.current;
        if (current.deletedNoteIds?.includes(note.id)) throw new Error('Upload stopped because this note was moved to the locker.');
        const latest = current.notes.find(item => item.id === note.id) || note;
        insertion = editCursor.current ?? insertion;
        const body = insertAttachment(latest.body, attachment.id, insertion);
        insertion += `{{daybook-file:${attachment.id}}}`.length;
        editCursor.current = insertion;
        const updatedAt = new Date().toISOString();
        note = { ...latest, attachments: [...latest.attachments.filter(item => item.id !== attachment.id), attachment], body, updatedAt };
        commit({ ...current, notes: current.notes.some(item => item.id === note.id) ? current.notes.map(item => item.id === note.id ? note : item) : [note, ...current.notes], updatedAt });
        setToast(found ? `${file.name} linked from existing Drive file` : `${file.name} attached`);
      }
      editCursor.current = insertion;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Upload failed.');
    }
    setTransfer(null);
    if (fileInput.current) fileInput.current.value = '';
  }

  async function openPreview(file: Attachment) {
    if (!account) return;
    try {
      setError('');
      if (preview) URL.revokeObjectURL(preview.url);
      setTransfer({ kind: 'Opening preview', name: file.name, loaded: 0, total: file.size });
      const blob = await downloadFile(account, file, (loaded, total) => setTransfer({ kind: 'Opening preview', name: file.name, loaded, total }));
      setPreview({ file, url: URL.createObjectURL(blob), blob });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not preview file.');
    }
    setTransfer(null);
  }

  async function downloadAttachment(file: Attachment) {
    if (!account) return;
    try {
      const cached = preview?.file.id === file.id ? preview.blob : null;
      if (!cached) setTransfer({ kind: 'Downloading', name: file.name, loaded: 0, total: file.size });
      setToast(`Downloading ${file.name}…`);
      saveBlob(cached || await downloadFile(account, file, (loaded, total) => setTransfer({ kind: 'Downloading', name: file.name, loaded, total })), file.name);
      setToast(`${file.name} is ready to save`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download file.');
    }
    setTransfer(null);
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
      if (workspaceRef.current.deletedNoteIds?.includes(activeNote.id)) return;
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

  async function startVoice() {
    const SpeechRecognition = (window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
    const useDevice = voiceMode === 'local' || (!SpeechRecognition && voiceMode === 'browser');
    const target = activeNote || createNote();
    voiceNoteId.current = target.id;
    setError('');
    if (voiceMode !== 'browser' || !SpeechRecognition) {
      if (!useDevice && !provider.key.trim()) { setError('Browser dictation is unavailable. Choose On-device Whisper, or add an AI key in Settings.'); return; }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setError('Microphone recording is unavailable in this browser.'); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const format = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
        const service = new MediaRecorder(stream, format ? { mimeType: format } : undefined);
        recordingChunks.current = [];
        service.ondataavailable = event => { if (event.data.size) recordingChunks.current.push(event.data); };
        service.onstop = async () => {
          stream.getTracks().forEach(track => track.stop());
          setListening(false);
          setVoiceBusy(true);
          try {
            const blob = new Blob(recordingChunks.current, { type: service.mimeType || 'audio/webm' });
            if (blob.size < 500) throw new Error('No speech was recorded. Try again and speak near the microphone.');
            const extension = blob.type.includes('mp4') ? 'm4a' : 'webm';
            const file = new File([blob], `dictation.${extension}`, { type: blob.type });
            const words = useDevice ? await localTranscribe(file, false, language === 'other' ? customLanguage || 'en' : language) : await transcribeAudio(file, provider);
            if (!words.trim()) throw new Error('No words were detected. Try again or choose another language.');
            appendDictation(words);
            setToast('Speech added to your diary. Please review the transcript.');
          } catch (cause) { setError(cause instanceof Error ? cause.message : 'Transcription failed.'); }
          finally { setVoiceBusy(false); recorder.current = null; }
        };
        service.start();
        recorder.current = service;
        setListening(true);
        setToast('Microphone is recording. Click Stop to transcribe.');
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Microphone access was denied.'); }
      return;
    }
    const service = new SpeechRecognition();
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
    service.onerror = (event: { error: string }) => { const message = event.error === 'not-allowed' ? 'Microphone permission was denied. Allow microphone access in browser site settings.' : event.error === 'network' ? 'The browser speech service could not connect. Choose On-device Whisper or AI transcription.' : `Voice typing: ${event.error}. Choose On-device Whisper or AI transcription if this browser service is unavailable.`; setError(message); setListening(false); };
    service.onend = () => { setListening(false); recognition.current = null; };
    try { service.start(); recognition.current = service; setListening(true); setToast('Listening. Final words appear in your diary.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start microphone.'); }
  }

  function stopVoice() {
    if (recorder.current?.state === 'recording') recorder.current.stop();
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
    if (!question.trim() || chatInFlight.current) return;
    chatInFlight.current = true; setChatBusy(true); setError('');
    const original = activeChat || { id: crypto.randomUUID(), title: question.slice(0, 44), messages: [], updatedAt: new Date().toISOString() };
    const editIndex = original.messages.findIndex(message => message.id === editingMessageId);
    const chat = editIndex >= 0 ? { ...original, messages: original.messages.slice(0, editIndex) } : original;
    const userMessage = { id: crypto.randomUUID(), role: 'user' as const, content: question };
    const pending = { ...chat, title: chat.messages.length ? chat.title : question.slice(0, 44), messages: [...chat.messages, userMessage] };
    const intermediate = { ...workspace, chats: [pending, ...workspace.chats.filter(item => item.id !== chat.id)] };
    setChatId(chat.id);
    commit(intermediate);
    setChatDraft(''); setEditingMessageId(null);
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
      setChatDraft(question); setEditingMessageId(userMessage.id);
    } finally {
      chatInFlight.current = false; setChatBusy(false); setStatus('Ready');
    }
  }

  async function generateSuggestions() {
    setSuggestionsBusy(true); setError('');
    try {
      const current = workspaceRef.current;
      const chat: Chat = { id: crypto.randomUUID(), title: 'Life suggestions', messages: [], updatedAt: new Date().toISOString() };
      const facts = { today: todayKey(), notes: current.notes.length, openTasks: current.tasks.filter(task => !task.completedAt).length, overdueTasks: current.tasks.filter(task => !task.completedAt && task.date < todayKey()).length };
      const reply = await askLibrary(current, chat, `Give honest, kind, practical life suggestions grounded in the supplied notes and tasks. Facts: ${JSON.stringify(facts)}. Cite specific evidence, distinguish observations from guesses, and clearly state missing information. Do not flatter, diagnose, moralize or invent patterns. Suggest at most three small actions for the next seven days and explain why. If evidence is sparse, say so and ask one useful reflection question. Consider routines, sleep, learning, relationships and unfinished plans only when supported.`, provider);
      setSuggestions(reply.answer);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Suggestions failed.'); }
    finally { setSuggestionsBusy(false); }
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
      if (saveTimer.current) clearTimeout(saveTimer.current);
      ++saveVersion.current;
      await syncQueue.current.catch(() => undefined);
      setStatus('Restoring to Google Drive…');
      const restored = await restoreBackup(account, restoreFile, passphrase, workspace);
      const manifestId = await saveWorkspace(account, restored);
      setAccount({ ...account, manifestId });
      setWorkspace(restored);
      workspaceRef.current = restored;
      cacheWorkspace(account.id, restored);
      setWorkspaceDirty(account.id, false);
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
            ['tasks', 'Tasks', '☑'],
            ['insights', 'Insights', '◈'],
            ['suggestions', 'Suggestions', '☀'],
            ['diary', 'Diary', '▤'],
            ['notebook', 'Notebook', '▧'],
            ['locker', 'Locker', '▣'],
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
        {account && <div className="global-search"><span aria-hidden="true">⌕</span><input id="global-search" aria-label="Search everything" value={query} onFocus={() => setPage('search')} onChange={event => { setQuery(event.target.value); setPage('search'); }} placeholder="Search notes, tasks, files, and chats…" /><kbd>Ctrl K</kbd></div>}
        {transfer && <div className="transfer" role="status"><div><strong>{transfer.kind}: {transfer.name}</strong><span>{transfer.total && transfer.loaded !== undefined ? `${Math.min(100, Math.round(transfer.loaded / transfer.total * 100))}% · ${(transfer.loaded / 1048576).toFixed(1)} of ${(transfer.total / 1048576).toFixed(1)} MB` : 'Working…'}</span></div><progress max={transfer.total || 1} value={transfer.loaded || 0} /></div>}
        {toast && <div className="toast" role="status">{toast}<button onClick={() => setToast('')} aria-label="Dismiss notification">×</button></div>}
        {account && account.expiresAt - now < 5 * 60_000 && !account.serverManaged && <div className="session-banner" role="status"><span>{account.expiresAt <= now ? 'Drive access expired. Your diary edits are saved on this device until you reconnect.' : 'Drive access expires soon. Renew it to keep syncing.'}</span><button className="quiet" onClick={() => connect(account.email)}>Renew Drive access</button></div>}
        {!account && page !== 'settings' && <section className="marketing">
          <div className="marketing-hero"><div><p className="eyebrow">A calmer place for everything that matters</p>
          <h1>Your days, in one thoughtful space.</h1>
          <p>Plan tasks, keep a diary, collect files, and find connections across your work. Your workspace lives in your Google Drive; you choose the AI provider.</p>
          <button className="primary" disabled={!authModeReady} onClick={() => connect(localStorage.getItem(lastAccountKey) || undefined)}>{localStorage.getItem(lastAccountKey) ? `Continue as ${localStorage.getItem(lastAccountKey)}` : 'Continue with Google & Drive'}</button>
          <p className="hint">Google sign-in requests Drive access to save your workspace. Bring your own AI key when you want AI features.</p></div>
          <div className="marketing-preview" aria-label="Daybook dashboard preview"><div className="preview-mini-header">❧ Daybook <span>Today · Tasks · Diary · AI</span></div><h3>Make room for today.</h3><div className="preview-mini-stat"><strong>03</strong><span>things to focus on</span></div><div className="preview-mini-task">✓ &nbsp; Write a little today</div><div className="preview-mini-task">○ &nbsp; Finish your priorities</div><div className="preview-mini-note">Dear diary, today I noticed…</div></div></div>
          <div className="marketing-features"><article><span>01 / Plan</span><h2>Tasks that stay with you</h2><p>Labels, optional reminders, and unfinished tasks that carry into each new day until you complete them.</p></article><article><span>02 / Remember</span><h2>A diary with context</h2><p>Write around files, jump through the calendar, link notes, and find any detail with global search.</p></article><article><span>03 / Understand</span><h2>AI that knows your library</h2><p>Chat across indexed notes, files, tasks, and past chats with your own Gemini, Groq, or OpenAI key.</p></article><article><span>04 / Own</span><h2>Your Drive, your data</h2><p>Connect multiple Google accounts. Export an encrypted backup and restore it into another account when needed.</p></article></div>
          <div className="marketing-trust"><strong>Designed for your data.</strong><p>Daybook stores workspace data in your Google Drive app data. Files are indexed for search and AI; the excerpts needed for a question are sent to your chosen AI provider. You can disconnect an account or take an encrypted backup anytime.</p></div>
          {savedAccounts.length > 0 && <div className="known-accounts">
            <h3>Reconnect an account</h3>
            {savedAccounts.map(item => <div className="account-entry" key={item.id}><button className="account-select" onClick={() => connect(item.email)}>{item.email}</button><button className="account-remove" aria-label={`Remove ${item.email} from Daybook`} title={`Remove ${item.email}`} onClick={() => removeAccount(item)}><TrashIcon /></button></div>)}
          </div>}
          <button className="text-button" onClick={() => setPage('settings')}>Google setup and settings</button>
        </section>}
        {account && page === 'today' && <section>
          <p className="eyebrow">Your dashboard</p>
          <h1>Make room for today.</h1>
          <p className="dashboard-subtitle">{dateTitle(todayKey())} · Your plans, writing, and knowledge at a glance.</p>
          <div className="metric-row"><article><strong>{dueTasks.length}</strong><span>Tasks to focus on</span></article><article><strong>{stats.completed}</strong><span>Completed this week</span></article><article><strong>{workspace.notes.length}</strong><span>Notes in your library</span></article><article><strong>{workspace.notes.reduce((count, note) => count + note.attachments.length, 0)}</strong><span>File references</span></article></div>
          <div className="dashboard-actions"><button className="primary" onClick={() => openDate(todayKey())}>Open today’s diary →</button><button className="quiet" onClick={() => setPage('tasks')}>Plan tasks</button><button className="quiet" onClick={() => setPage('insights')}>Weekly insights</button></div>
          <div className="dashboard-grid">
            <article className="paper-card today-tasks"><div className="card-heading"><h2>Today’s focus</h2><button className="text-button" onClick={() => setPage('tasks')}>View all →</button></div>{dueTasks.length ? dueTasks.slice(0, 6).map(task => <label className="task-row" key={task.id}><input type="checkbox" onChange={() => updateTask(task.id, { completedAt: new Date().toISOString() })} /><span><strong>{task.title}</strong><small>{task.label}{task.date < todayKey() ? ' · carried forward' : ''}</small></span></label>) : <p>No open tasks. Add one to give today a shape.</p>}</article>
            <article className="paper-card">
              <h2>Today’s note</h2>
              <p>{workspace.notes.find(item => item.date === todayKey())?.body.replace(/\{\{daybook-file:[^}]+\}\}/g, '[attached file]').slice(0, 220) || 'Begin with a thought, a plan, or a memory.'}</p>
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
        {account && page === 'tasks' && <section><p className="eyebrow">Your plans</p><h1>Tasks that keep moving with you.</h1><p className="hint">Unfinished tasks from earlier dates appear in today’s list until you mark them complete. Reminders notify you while Daybook is open.</p>
          <form className="task-form paper-card" onSubmit={addTask}><label>Task<input value={taskTitle} onChange={event => setTaskTitle(event.target.value)} placeholder="What needs doing?" required /></label><label>Date<input type="date" value={taskDate} onChange={event => setTaskDate(event.target.value)} required /></label><label>Label<input list="task-labels" value={taskLabel} onChange={event => setTaskLabel(event.target.value)} placeholder="work, personal…" /><datalist id="task-labels"><option value="work" /><option value="personal" /><option value="health" /><option value="wealth" /></datalist></label><label>Optional reminder<input type="datetime-local" value={taskReminder} onChange={event => setTaskReminder(event.target.value)} /></label><button className="primary" type="submit">＋ Add task</button></form>
          <div className="task-sections"><article className="paper-card"><h2>Open · {dueTasks.length}</h2>{dueTasks.length ? dueTasks.map(task => <div className="task-row" key={task.id}><input type="checkbox" aria-label={`Complete ${task.title}`} onChange={() => updateTask(task.id, { completedAt: new Date().toISOString() })} /><span><strong>{task.title}</strong><small>{task.label} · {task.date < todayKey() ? `Carried from ${task.date}` : task.date}{task.reminderAt ? ` · Reminder ${format(new Date(task.reminderAt), 'MMM d, h:mm a')}` : ''}</small></span><button className="task-delete" aria-label={`Delete ${task.title}`} onClick={() => { if (confirm(`Delete ${task.title}?`)) { const current = workspaceRef.current; commit({ ...current, tasks: current.tasks.filter(item => item.id !== task.id), deletedTaskIds: [...new Set([...(current.deletedTaskIds || []), task.id])], updatedAt: new Date().toISOString() }); } }}><TrashIcon /></button></div>) : <p className="hint">Nothing is due yet.</p>}</article><article className="paper-card"><h2>Coming up</h2>{(workspace.tasks || []).filter(task => !task.completedAt && task.date > todayKey()).sort((a,b) => a.date.localeCompare(b.date)).map(task => <div className="task-row" key={task.id}><input type="checkbox" aria-label={`Complete ${task.title}`} onChange={() => updateTask(task.id, { completedAt: new Date().toISOString() })} /><span><strong>{task.title}</strong><small>{task.label} · {task.date}</small></span></div>)}<h2 className="completed-heading">Completed</h2>{(workspace.tasks || []).filter(task => task.completedAt).sort((a,b) => (b.completedAt || '').localeCompare(a.completedAt || '')).slice(0, 15).map(task => <div className="task-row done" key={task.id}><input type="checkbox" checked aria-label={`Reopen ${task.title}`} onChange={() => updateTask(task.id, { completedAt: undefined })} /><span><strong>{task.title}</strong><small>{task.label} · Completed {task.completedAt?.slice(0,10)}</small></span></div>)}</article></div>
        </section>}
        {account && page === 'insights' && <section><p className="eyebrow">Weekly review</p><h1>Notice what moved forward.</h1><p className="hint">The numbers come from tasks saved in your Drive. AI reflection uses your selected provider and the knowledge available to your assistant.</p><div className="metric-row"><article><strong>{stats.planned}</strong><span>Planned this week</span></article><article><strong>{stats.completed}</strong><span>Completed this week</span></article><article><strong>{stats.carried}</strong><span>Carried from earlier</span></article><article><strong>{stats.completionRate}%</strong><span>Planned tasks completed</span></article></div><div className="insight-grid"><article className="paper-card"><h2>Progress by label</h2>{[...new Set((workspace.tasks || []).map(task => task.label))].map(label => { const group = workspace.tasks.filter(task => task.label === label); return <div className="label-progress" key={label}><span>{label}</span><progress value={group.filter(task => task.completedAt).length} max={group.length || 1} /><small>{group.filter(task => task.completedAt).length}/{group.length}</small></div>; })}<p className="hint">Counts include your full task history.</p></article><article className="paper-card"><h2>AI reflection</h2><p>Ask your connected AI to review this week’s plans alongside your notes and chats.</p><button className="primary" onClick={generateInsight} disabled={!provider.key.trim()}>Generate weekly insight</button>{!provider.key.trim() && <p className="hint">Add an AI key in Settings to enable this.</p>}{insight && <p className="insight-response">{insight}</p>}</article></div></section>}
        {account && page === 'diary' && <section>
          <div className="heading-row">
            <div><p className="eyebrow">Diary</p><h1>{activeNote?.title || dateTitle(date)}</h1></div>
            <div className="heading-actions"><button className="quiet" onClick={() => openDate(todayKey())}>Today</button><button className="primary" onClick={createNote}>＋ Entry for this day</button><button className="quiet" onClick={() => createFreeNote()}>＋ Undated note</button></div>
          </div>
          <div className="note-grid day-note-grid" aria-label="Notes for selected day">{workspace.notes.filter(note => note.date === date).map(note => <button className={`paper-card note-tile ${note.id === activeNote?.id ? 'active' : ''}`} key={note.id} onClick={() => setNoteId(note.id)}><small>{note.attachments.length ? `${note.attachments.length} files · ` : ''}{date}</small><h2>{note.title}</h2><p>{note.body.replace(/\{\{daybook-file:[^}]+\}\}/g, '').slice(0, 130) || 'A blank page, ready for you.'}</p></button>)}</div><div className="diary-grid">
            <div className="calendar paper-card">
              <div className="calendar-top"><button onClick={() => setMonth(subMonths(month, 1))}>‹</button><h2>{format(month, 'MMMM yyyy')}</h2><button onClick={() => setMonth(addMonths(month, 1))}>›</button></div>
              <div className="calendar-days">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => <b key={day}>{day}</b>)}
                {monthDays.map(day => {
                  const key = format(day, 'yyyy-MM-dd');
                  return <button key={key} className={key === date ? 'current' : ''} onClick={() => openDate(key)}>{format(day, 'd')}{workspace.notes.some(note => note.date === key) && <i />}</button>;
                })}
              </div>
              <button className="quiet" onClick={() => openDate(todayKey())}>Go to today</button><h3 className="day-notes-heading">Notes on {date}</h3><div className="day-note-list">{workspace.notes.filter(note => note.date === date).map(note => <button key={note.id} className={note.id === activeNote?.id ? 'list-row active' : 'list-row'} onClick={() => setNoteId(note.id)}>{note.title || 'Untitled'}</button>)}</div>
            </div>
            <div className="editor paper-card">
              {activeNote && <><label className="field-label" htmlFor="note-title">Title</label><input className="title-input" id="note-title" value={activeNote.title} onChange={event => updateNote({ title: event.target.value })} /></>}
              <label className="field-label" htmlFor="note-body">Daily entry</label>
              <div className="entry-blocks" id="note-body">{splitEntry(activeNote?.body || '').map((part, index, parts) => part.type === 'file' ? (() => { const file = activeNote?.attachments.find(item => item.id === part.id); return file ? <button key={`${part.id}-${index}`} className="attachment inline-attachment" onClick={() => openPreview(file)}>{file.thumbnail ? <img src={file.thumbnail} alt="" /> : <b aria-hidden="true">▧</b>}<span>{file.name}<small>{(file.size / 1024).toFixed(0)} KB · Click to preview</small></span></button> : null; })() : <textarea key={`text-${index}`} aria-label={index ? 'Diary text after attachment' : 'Diary text'} placeholder={index ? 'Continue writing…' : 'What’s on your mind?'} value={part.text} onChange={event => { const before = parts.slice(0, index).map(item => item.type === 'text' ? item.text.length : `{{daybook-file:${item.id}}}`.length).reduce((a,b) => a+b,0); editCursor.current = before + event.currentTarget.selectionStart; updateNote({ body: updateEntryPart(activeNote?.body || '', index, event.target.value) }); }} onSelect={event => { const before = parts.slice(0, index).map(item => item.type === 'text' ? item.text.length : `{{daybook-file:${item.id}}}`.length).reduce((a,b) => a+b,0); editCursor.current = before + event.currentTarget.selectionStart; }} />)}</div>
              <div className="editor-actions">
                <input ref={fileInput} type="file" multiple hidden onChange={event => attachFiles(event.target.files)} />
                <button className="quiet" onClick={() => { editCursor.current ??= (activeNote?.body || '').length; fileInput.current?.click(); }}>＋ Attach at cursor</button>
                <select aria-label="Dictation language" value={language} onChange={event => setLanguage(event.target.value)}>
                  <option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option><option value="te-IN">Telugu</option><option value="en-US">English (US)</option><option value="es-ES">Spanish</option><option value="fr-FR">French</option><option value="de-DE">German</option><option value="ja-JP">Japanese</option><option value="ar-SA">Arabic</option><option value="other">Other language</option>
                </select>
                {language === 'other' && <input className="locale-input" aria-label="Language code" placeholder="Language code, e.g. ta-IN" value={customLanguage} onChange={event => setCustomLanguage(event.target.value)} />}
                <select aria-label="Voice typing method" value={voiceMode} onChange={event => setVoiceMode(event.target.value as 'browser' | 'ai' | 'local')}><option value="browser">Live browser voice</option><option value="ai">AI transcription</option><option value="local">On-device Whisper (no setup)</option></select>
                <button className="quiet" disabled={voiceBusy} onClick={listening ? stopVoice : startVoice}>{voiceBusy ? 'Transcribing…' : listening ? '■ Stop voice typing' : '● Voice typing'}</button>
              </div>
              {activeNote && <button className="quiet" disabled={listening || voiceBusy || chatBusy || !!transfer} onClick={() => { stopVoice(); setPendingLockerId(activeNote.id); setDiaryAIResponse(''); setSuggestions(''); setInsight(''); setNoteId(null); setPage('locker'); }}>Move to locker</button>}<div className="diary-ai-actions"><span>AI for this entry</span><button className="quiet" onClick={() => runDiaryAI('summarize')}>Summarize</button><button className="quiet" onClick={() => runDiaryAI('connections')}>Find connections</button><button className="quiet" onClick={() => runDiaryAI('rewrite')}>Improve writing</button></div>
              {diaryAIResponse && <div className="diary-ai-result"><strong>AI response</strong><p>{diaryAIResponse}</p><button className="quiet" onClick={() => updateNote({ body: `${activeNote?.body || ''}\n\n${diaryAIResponse}` })}>Add to note</button></div>}
              {voiceBusy && <p className="hint" role="status">{deviceStatus}</p>}
              {voiceDraft && <div className="voice-review"><strong>Live transcript</strong><p>Final phrases enter your diary automatically. Correct any words in the editor.</p><textarea value={voiceDraft} onChange={event => setVoiceDraft(event.target.value)} /><button className="primary" onClick={applyVoice}>Insert remaining words</button><button className="quiet" onClick={() => setVoiceDraft('')}>Discard</button></div>}
              <div className="attachments">
                {activeNote?.attachments.filter(file => !activeNote.body.includes(`{{daybook-file:${file.id}}}`)).map(file => <button key={file.id} className="attachment" onClick={() => openPreview(file)}>{file.thumbnail ? <img src={file.thumbnail} alt="" /> : <b aria-hidden="true">▧</b>}<span>{file.name}<small>{(file.size / 1024).toFixed(0)} KB</small></span></button>)}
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
            <div className="messages">{activeChat?.messages.map(message => <article className={message.role} key={message.id}><p>{message.content}</p><div className="message-actions"><button className="quiet" onClick={() => navigator.clipboard.writeText(message.content).then(() => setToast('Copied')).catch(() => setError('Clipboard unavailable. Select and copy the text.'))}>Copy</button>{message.role === 'user' && <><button className="quiet" disabled={chatBusy} onClick={() => { setEditingMessageId(message.id); setChatDraft(message.content); }}>Edit prompt</button><button className="quiet" disabled={chatBusy} onClick={() => { setEditingMessageId(null); setChatDraft(message.content); }}>Reuse prompt</button></>}</div>{message.sources?.map((source, index) => <button key={index} className="source" onClick={() => { if (source.noteId) { const note = workspace.notes.find(item => item.id === source.noteId); setNoteId(source.noteId); setDate(note?.date || todayKey()); setPage('diary'); } else if (source.chatId) setChatId(source.chatId); }}>{source.label}</button>)}</article>)}</div>
            <form onSubmit={event => { event.preventDefault(); sendQuestion(chatDraft); }}><label htmlFor="chat-question">{editingMessageId ? 'Edit and resend (replaces later replies)' : 'Your prompt'}</label><textarea id="chat-question" name="question" value={chatDraft} onChange={event => setChatDraft(event.target.value)} placeholder="Ask about your diary, files, and chats" /><button className="primary" type="submit" disabled={chatBusy || !chatDraft.trim()}>{chatBusy ? 'Thinking…' : editingMessageId ? 'Save and resend' : 'Send'}</button>{editingMessageId && <button type="button" className="quiet" onClick={() => { setEditingMessageId(null); setChatDraft(''); }}>Cancel edit</button>}</form>
          </div>
        </section>}
        {account && page === 'locker' && <LockerPage key={account.id} account={account} workspace={workspace} pendingId={pendingLockerId} privacyBusy={chatBusy || suggestionsBusy || diaryAIResponse === 'Thinking…' || insight === 'Reviewing your week…' || !!transfer} commit={commit} persist={persistPrivate} moved={() => { setPendingLockerId(null); setChatId(null); }} />}
        {account && page === 'notebook' && <NotebookPage key={account.id} workspace={workspace} account={account} provider={provider} getWorkspace={() => workspaceRef.current} commit={commit} />}
        {account && page === 'suggestions' && <section><p className="eyebrow">A thoughtful check-in</p><h1>Small changes. A better everyday.</h1><p className="hint">Honest suggestions from the ordinary notes and tasks you’ve shared with Daybook. Locker content is never included. The AI receives selected evidence, not a complete understanding of your life.</p><div className="metric-row"><article><strong>{workspace.notes.length}</strong><span>Notes to learn from</span></article><article><strong>{dueTasks.length}</strong><span>Open tasks due</span></article><article><strong>0</strong><span>Locker notes shared</span></article></div><article className="paper-card"><h2>A fresh perspective</h2><p>Find one useful next step, supported by your own experiences.</p><button className="primary" disabled={suggestionsBusy || !provider.key.trim()} onClick={generateSuggestions}>{suggestionsBusy ? 'Reviewing your notes…' : 'Get honest suggestions'}</button>{!provider.key.trim() && <p className="hint">Add your AI provider key in Settings first.</p>}{suggestions && <div className="insight-response">{suggestions}</div>}</article></section>}
        {account && page === 'search' && <section><p className="eyebrow">Find anything</p><h1>Search your workspace</h1><p className="hint">Type in the search bar above to jump to a note, task, file, or chat.</p><div className="search-results">{results.map(result => <button className="list-row paper-card" key={result.kind + result.id} onClick={() => { if (result.kind === 'note') { setNoteId(result.id); setDate(result.date || todayKey()); setPage('diary'); } else if (result.kind === 'file' && result.attachment) { const parent = workspace.notes.find(note => note.attachments.some(file => file.id === result.attachment?.id)); setNoteId(parent?.id || null); setDate(parent?.date || todayKey()); setPage('diary'); openPreview(result.attachment); } else if (result.kind === 'task') setPage('tasks'); else { setChatId(result.id); setPage('chat'); } }}><span><small>{result.kind} {result.date || ''}</small><strong>{result.label}</strong><em>{result.excerpt}</em></span><span>→</span></button>)}</div></section>}
        {page === 'settings' && <section><p className="eyebrow">Settings</p><h1>Accounts, AI & backup</h1>
          <div className="settings-grid">
            <article className="paper-card"><h2>Google Drive</h2><p>Connect each account to its own private workspace. Your diary and files stay in that account’s Drive.</p><button className="primary" onClick={() => connect()}>{account ? 'Add Google account' : 'Connect Google'}</button>{savedAccounts.map(item => <div className="account-entry" key={item.id}><button className="account-select" onClick={() => connect(item.email)}>{item.email}<span>{account?.id === item.id ? 'Active' : 'Connect'}</span></button><button className="account-remove" aria-label={`Remove ${item.email} from Daybook`} title={`Remove ${item.email}`} onClick={() => removeAccount(item)}><TrashIcon /></button></div>)}{account?.folderId && <a href={`https://drive.google.com/drive/folders/${account.folderId}`} target="_blank" rel="noreferrer">Open visible Daybook folder ↗</a>}<p className="hint">Removing an account here disconnects it from this device. Its Drive data remains available when you connect it again.</p></article>
            <article className="paper-card"><h2>AI provider</h2><p>Your key is saved on this device for your Google account. Daybook detects familiar key formats; you can change the provider if needed.</p><p className="hint">Keys are saved on this device for your connected account. Anyone with access to this browser may use them. Avoid saving keys on shared devices.</p><label className="field-label" htmlFor="api-key">Paste API key</label><input id="api-key" type="password" autoComplete="off" value={provider.key} onChange={event => { const key = event.target.value; const detected = provider.provider === 'custom' ? null : providerForKey(key); const next = { ...provider, key, provider: detected || provider.provider, model: detected && detected !== provider.provider ? modelDefaults[detected] : provider.model }; setProvider(next); persistProvider(next); setModels([]); setModelStatus(detected ? `Detected ${detected}. Load models to verify the key.` : 'Choose a provider for this key.'); }} onBlur={() => { if (provider.key.trim() && !models.length) discoverModels(provider); }} /><label className="field-label">Provider</label><select aria-label="AI provider" value={provider.provider} onChange={event => { const next = loadProviderProfile(event.target.value as Provider, account?.id); setProvider(next); persistProvider(next); setModels([]); }}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option><option value="groq">Groq</option><option value="custom">Custom (OpenAI-compatible)</option></select>{provider.provider === 'custom' && <><label className="field-label" htmlFor="custom-base-url">API base URL</label><input id="custom-base-url" type="url" placeholder="https://your-provider.example/v1" value={provider.baseUrl || ''} onChange={event => { const next = { ...provider, baseUrl: event.target.value }; setProvider(next); persistProvider(next); setModels([]); }} /><p className="hint">Use an OpenAI-compatible API. The provider must allow requests from this website (CORS).</p></>}<button className="quiet" disabled={!provider.key.trim()} onClick={() => discoverModels(provider)}>Load available models</button><p className="hint" role="status">{modelStatus || 'Models are loaded directly from your provider. Free access and pricing depend on your account.'}</p><label className="field-label" htmlFor="model">Selected model</label><input id="model" list="available-models" value={provider.model} onChange={event => { const next = { ...provider, model: event.target.value }; setProvider(next); persistProvider(next); }} /><datalist id="available-models">{models.map(model => <option key={model} value={model} />)}</datalist>{models.length > 0 && <div className="model-chips">{models.map(model => <button key={model} className={provider.model === model ? 'active' : ''} onClick={() => { const next = { ...provider, model }; setProvider(next); persistProvider(next); }}>{model}{provider.provider === 'gemini' && ['gemini-2.5-flash', 'gemini-2.5-flash-lite'].includes(model) ? ' · documented free tier' : ''}</button>)}</div>}<a href={provider.provider === 'gemini' ? 'https://ai.google.dev/gemini-api/docs/pricing' : provider.provider === 'groq' ? 'https://console.groq.com/docs/rate-limits' : 'https://platform.openai.com/pricing'} target="_blank" rel="noreferrer">Check current model pricing and limits ↗</a><button className="quiet" onClick={() => { const next = { ...provider, key: '' }; setProvider(next); persistProvider(next); setModels([]); }}>Remove key</button><button className="quiet" onClick={() => { clearProviders(account?.id); setProvider({ ...provider, key: '' }); setModels([]); setToast('Saved provider keys removed from this device.'); }}>Remove all saved keys</button></article>
            <article className="paper-card"><h2>Encrypted backup</h2><p>Download your notes, chats, links, and original files. Restore them to the connected account.</p><label className="field-label" htmlFor="passphrase">Backup passphrase</label><input id="passphrase" type="password" value={passphrase} onChange={event => setPassphrase(event.target.value)} /><button className="primary" disabled={!account} onClick={makeBackup}>Download encrypted backup</button><label className="field-label" htmlFor="restore-file">Restore backup file</label><input id="restore-file" type="file" accept=".daybook" onChange={event => setRestoreFile(event.target.files?.[0] || null)} /><button className="quiet" disabled={!account || !restoreFile} onClick={importBackup}>Restore into {account?.email || 'connected account'}</button></article>
          </div>
        </section>}
      </main>
      {preview && <div className="preview-backdrop" role="dialog" aria-modal="true" aria-label={preview.file.name}><div className="preview-dialog"><div className="preview-top"><strong>{preview.file.name}</strong><div><button className="primary" onClick={() => downloadAttachment(preview.file)}>↓ Download</button><button className="quiet" onClick={() => { URL.revokeObjectURL(preview.url); setPreview(null); }}>Close</button></div></div><div className="preview-body">{preview.file.mime.startsWith('image/') ? <img src={preview.url} alt={preview.file.name} /> : preview.file.mime === 'application/pdf' ? <iframe referrerPolicy="no-referrer" src={preview.url} title={preview.file.name} /> : preview.file.mime.startsWith('text/') ? <iframe sandbox="" referrerPolicy="no-referrer" src={preview.url} title={preview.file.name} /> : <p>Preview unavailable for this file type. Use Download to save the original.</p>}</div><div className="preview-knowledge"><label htmlFor="file-description">Knowledge for AI and search</label><textarea id="file-description" placeholder="Add a description or transcript for files that cannot be read automatically" value={preview.file.description || ''} onChange={event => describeAttachment(preview.file, event.target.value)} /></div></div></div>}
    </div>
  );
}
