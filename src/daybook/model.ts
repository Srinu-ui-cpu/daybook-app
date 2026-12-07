export type Attachment = {
  id: string;
  hash: string;
  name: string;
  mime: string;
  size: number;
  driveId: string;
  extractedText?: string;
  description?: string;
  thumbnail?: string;
};

export type Note = {
  locked?: boolean;
  createdAt?: string;
  id: string;
  date?: string;
  title: string;
  body: string;
  attachments: Attachment[];
  updatedAt: string;
};

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: { noteId?: string; chatId?: string; label: string }[];
};

export type Chat = {
  deletedMessageIds?: string[];
  id: string;
  title: string;
  messages: Message[];
  updatedAt: string;
};

export type Task = {
  id: string;
  title: string;
  date: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  reminderAt?: string;
};

export type Workspace = {
  results?: AIResult[];
  deletedResultIds?: string[];
  locker?: { salt: string; iv: string; ciphertext: string; updatedAt: string; ancestors?: string[] };
  lockerFiles?: Attachment[];
  deletedLockerFileHashes?: string[];
  deletedChatIds?: string[];
  deletedNoteIds?: string[];
  notebooks?: Notebook[];
  deletedNotebookIds?: string[];
  version: 1;
  notes: Note[];
  chats: Chat[];
  tasks: Task[];
  deletedTaskIds: string[];
  updatedAt: string;
};

export type NotebookSource = { id: string; title: string; url?: string; text: string; attachment?: Attachment; updatedAt: string };
export type Notebook = { id: string; title: string; folderId: string; sources: NotebookSource[]; deletedSourceIds?: string[]; updatedAt: string };

export type ResultKind = 'insight' | 'suggestion' | 'diary' | 'translation' | 'chat';
export type AIResult = { id: string; kind: ResultKind; title: string; content: string; theme: 'sage' | 'sand' | 'sky' | 'rose'; noteId?: string; sources?: Message['sources']; createdAt: string; updatedAt: string };
export type SearchCategory = 'all' | 'text' | 'chat' | 'image' | 'pdf' | 'excel' | 'document' | 'audio' | 'video' | 'task' | 'result' | 'other';
export type SearchFilters = { from?: string; to?: string; category?: SearchCategory };

export type Account = {
  id: string;
  email: string;
  name: string;
  picture?: string;
  token: string;
  expiresAt: number;
  serverManaged?: boolean;
  manifestId?: string;
  folderId?: string;
};

export const emptyWorkspace = (): Workspace => ({
  version: 1,
  notes: [],
  chats: [],
  tasks: [],
  deletedTaskIds: [],
  updatedAt: new Date().toISOString(),
});

export function todayKey(): string {
  const date = new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function cacheKey(accountId: string): string {
  return `daybook:workspace:${accountId}`;
}

export function workspaceDirtyKey(accountId: string): string {
  return `daybook:dirty:${accountId}`;
}

export function isWorkspaceDirty(accountId: string): boolean {
  try { return localStorage.getItem(workspaceDirtyKey(accountId)) === '1'; }
  catch { return false; }
}

export function setWorkspaceDirty(accountId: string, dirty: boolean): void {
  try {
    if (dirty) localStorage.setItem(workspaceDirtyKey(accountId), '1');
    else localStorage.removeItem(workspaceDirtyKey(accountId));
  } catch { /* Storage may be unavailable; Drive sync still runs. */ }
}

// A reconnect may follow edits that were cached locally after the Drive token
// expired. Keep those edits and any newer changes made on another device.
export function mergeWorkspaces(remote: Workspace, local: Workspace): Workspace {
  const deletedNoteIds = [...new Set([...(remote.deletedNoteIds || []), ...(local.deletedNoteIds || [])])];
  const deletedChatIds = [...new Set([...(remote.deletedChatIds || []), ...(local.deletedChatIds || [])])];
  const notes = new Map(remote.notes.map(note => [note.id, note]));
  for (const note of local.notes) {
    const other = notes.get(note.id);
    if (!other) { notes.set(note.id, note); continue; }
    const newest = note.updatedAt >= other.updatedAt ? note : other;
    const attachments = new Map(other.attachments.map(file => [file.id, file]));
    for (const file of note.attachments) attachments.set(file.id, file);
    notes.set(note.id, { ...newest, attachments: [...attachments.values()] });
  }
  const chats = new Map(remote.chats.map(chat => [chat.id, chat]));
  for (const chat of local.chats) {
    const other = chats.get(chat.id);
    if (!other) { chats.set(chat.id, chat); continue; }
    const newest = chat.updatedAt >= other.updatedAt ? chat : other;
    const messages = new Map(other.messages.map(message => [message.id, message]));
    for (const message of chat.messages) messages.set(message.id, message);
    const deletedMessageIds = [...new Set([...(other.deletedMessageIds || []), ...(chat.deletedMessageIds || [])])];
    chats.set(chat.id, { ...newest, deletedMessageIds, messages: [...messages.values()].filter(message => !deletedMessageIds.includes(message.id)) });
  }
  const deletedTaskIds = [...new Set([...(remote.deletedTaskIds || []), ...(local.deletedTaskIds || [])])];
  const deleted = new Set(deletedTaskIds);
  const tasks = new Map((remote.tasks || []).filter(task => !deleted.has(task.id)).map(task => [task.id, task]));
  for (const task of local.tasks || []) {
    if (deleted.has(task.id)) continue;
    const other = tasks.get(task.id);
    if (!other || task.updatedAt >= other.updatedAt) tasks.set(task.id, task);
  }
  return {
    version: 1,
    notes: [...notes.values()].filter(note => !deletedNoteIds.includes(note.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    deletedNoteIds,
    deletedChatIds,
    deletedLockerFileHashes: [...new Set([...(remote.deletedLockerFileHashes || []), ...(local.deletedLockerFileHashes || [])])],
    lockerFiles: [...new Map([...(remote.lockerFiles || []), ...(local.lockerFiles || [])].map(file => [file.hash, file])).values()].filter(file => !remote.deletedLockerFileHashes?.includes(file.hash) && !local.deletedLockerFileHashes?.includes(file.hash)),
    locker: mergeLocker(remote.locker, local.locker),
    ...mergeNotebooks(remote, local),
    ...mergeResults(remote, local),
    chats: [...chats.values()].filter(chat => !deletedChatIds.includes(chat.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    tasks: [...tasks.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    deletedTaskIds,
    updatedAt: new Date().toISOString(),
  };
}

export function loadCached(accountId: string): Workspace {
  try {
    const data = localStorage.getItem(cacheKey(accountId));
    return data ? normalizeWorkspace(JSON.parse(data) as Workspace) : emptyWorkspace();
  } catch {
    return emptyWorkspace();
  }
}

export function normalizeWorkspace(workspace: Workspace): Workspace {
  return { ...workspace, results: workspace.results || [], deletedResultIds: workspace.deletedResultIds || [], notebooks: workspace.notebooks || [], deletedNotebookIds: workspace.deletedNotebookIds || [], deletedNoteIds: workspace.deletedNoteIds || [], tasks: Array.isArray(workspace.tasks) ? workspace.tasks : [], deletedTaskIds: Array.isArray(workspace.deletedTaskIds) ? workspace.deletedTaskIds : [] };
}

function mergeResults(remote: Workspace, local: Workspace) {
  const deletedResultIds = [...new Set([...(remote.deletedResultIds || []), ...(local.deletedResultIds || [])])];
  const results = new Map((remote.results || []).map(result => [result.id, result]));
  for (const result of local.results || []) { const other = results.get(result.id); if (!other || result.updatedAt >= other.updatedAt) results.set(result.id, result); }
  return { deletedResultIds, results: [...results.values()].filter(result => !deletedResultIds.includes(result.id) && (!result.noteId || ![...(remote.deletedNoteIds||[]),...(local.deletedNoteIds||[])].includes(result.noteId))).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)) };
}

function mergeLocker(remote: Workspace['locker'], local: Workspace['locker']) {
  if (!remote || !local) return remote || local;
  if (remote.ciphertext === local.ciphertext) return local;
  if (local.ancestors?.includes(remote.iv)) return local;
  if (remote.ancestors?.includes(local.iv)) return remote;
  throw new Error('Locker changed on another device. Sync stopped to preserve both encrypted versions. Export a backup of this device before reconnecting; do not overwrite either locker.');
}

function mergeNotebooks(remote: Workspace, local: Workspace) {
  const deletedNotebookIds = [...new Set([...(remote.deletedNotebookIds || []), ...(local.deletedNotebookIds || [])])];
  const notebooks = new Map((remote.notebooks || []).map(book => [book.id, book]));
  for (const book of local.notebooks || []) {
    const other = notebooks.get(book.id);
    if (!other) { notebooks.set(book.id, book); continue; }
    const newest = book.updatedAt >= other.updatedAt ? book : other;
    const deletedSourceIds = [...new Set([...(other.deletedSourceIds || []), ...(book.deletedSourceIds || [])])];
    const sources = new Map(other.sources.map(source => [source.id, source]));
    for (const source of book.sources) { const remote = sources.get(source.id); if (!remote || source.updatedAt >= remote.updatedAt) sources.set(source.id, source); }
    notebooks.set(book.id, { ...newest, deletedSourceIds, sources: [...sources.values()].filter(source => !deletedSourceIds.includes(source.id)) });
  }
  return { deletedNotebookIds, notebooks: [...notebooks.values()].filter(book => !deletedNotebookIds.includes(book.id)) };
}

export function cacheWorkspace(accountId: string, workspace: Workspace): boolean {
  try {
    localStorage.setItem(cacheKey(accountId), JSON.stringify(workspace));
    return true;
  } catch {
    return false;
  }
}

export function textOf(note: Note): string {
  if (note.locked) return '';
  return [
    note.title,
    note.body.replace(/\{\{daybook-file:[^}]+\}\}/g, ''),
    ...note.attachments.map(file => `${file.name} ${file.description || ''} ${file.extractedText || ''}`),
  ].join('\n');
}

export function attachmentCategory(file: Attachment): SearchCategory {
  if (file.mime.startsWith('image/')) return 'image';
  if (file.mime === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (/\.(xlsx?|csv|ods)$/i.test(file.name) || /spreadsheet|excel/.test(file.mime)) return 'excel';
  if (/\.(docx?|pptx?|odt|rtf)$/i.test(file.name)) return 'document';
  if (file.mime.startsWith('audio/')) return 'audio';
  if (file.mime.startsWith('video/')) return 'video';
  if (file.mime.startsWith('text/') || /\.(txt|md|json|xml)$/i.test(file.name)) return 'text';
  return 'other';
}

export function searchWorkspace(workspace: Workspace, input: string, filters: SearchFilters = {}) {
  const query = input.trim().toLocaleLowerCase();
  const notes = workspace.notes.filter(note => !note.locked);
  const items = [
    ...notes.map(note => ({ id: note.id, kind: 'note' as const, category: 'text' as SearchCategory, label: note.title, date: note.date || note.updatedAt.slice(0,10), excerpt: textOf(note).slice(0,180), content: textOf(note), attachment: undefined as Attachment | undefined })),
    ...notes.flatMap(note => note.attachments.map(attachment => ({ id: `${note.id}:${attachment.id}`, kind: 'file' as const, category: attachmentCategory(attachment), label: attachment.name, date: note.date || note.updatedAt.slice(0,10), excerpt: attachment.description?.slice(0,180) || attachment.extractedText?.slice(0,180) || `Attached to ${note.title}`, content: `${attachment.name}\n${attachment.description || ''}\n${attachment.extractedText || ''}`, attachment }))),
    ...workspace.chats.map(chat => ({ id: chat.id, kind: 'chat' as const, category: 'chat' as SearchCategory, label: chat.title, date: chat.updatedAt.slice(0,10), excerpt: chat.messages.map(message => message.content).join(' ').slice(0,180), content: `${chat.title} ${chat.messages.map(message => message.content).join(' ')}`, attachment: undefined as Attachment | undefined })),
    ...(workspace.tasks || []).map(task => ({ id: task.id, kind: 'task' as const, category: 'task' as SearchCategory, label: task.title, date: task.date, excerpt: `${task.label} · ${task.completedAt ? 'Completed' : 'Open'}`, content: `${task.title} ${task.label}`, attachment: undefined as Attachment | undefined })),
    ...(workspace.results || []).map(result => ({ id: result.id, kind: 'result' as const, category: 'result' as SearchCategory, label: result.title, date: result.createdAt.slice(0,10), excerpt: result.content.slice(0,180), content: `${result.title} ${result.content}`, attachment: undefined as Attachment | undefined })),
  ];
  return items.filter(item => (!query || item.content.toLocaleLowerCase().includes(query)) && (!filters.category || filters.category === 'all' || item.category === filters.category) && (!filters.from || item.date >= filters.from) && (!filters.to || item.date <= filters.to))
    .sort((a,b) => query ? a.content.toLocaleLowerCase().indexOf(query) - b.content.toLocaleLowerCase().indexOf(query) : b.date.localeCompare(a.date));
}
