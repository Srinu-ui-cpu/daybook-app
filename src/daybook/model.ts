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
  version: 1;
  notes: Note[];
  chats: Chat[];
  tasks: Task[];
  deletedTaskIds: string[];
  updatedAt: string;
};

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
    chats.set(chat.id, { ...newest, messages: [...messages.values()] });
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
    notes: [...notes.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    chats: [...chats.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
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
  return { ...workspace, tasks: Array.isArray(workspace.tasks) ? workspace.tasks : [], deletedTaskIds: Array.isArray(workspace.deletedTaskIds) ? workspace.deletedTaskIds : [] };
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
  return [
    note.title,
    note.body.replace(/\{\{daybook-file:[^}]+\}\}/g, ''),
    ...note.attachments.map(file => `${file.name} ${file.description || ''} ${file.extractedText || ''}`),
  ].join('\n');
}

export function searchWorkspace(workspace: Workspace, input: string) {
  const query = input.trim().toLocaleLowerCase();
  if (!query) return [];
  return [
    ...workspace.notes.map(note => ({
      id: note.id,
      kind: 'note' as const,
      label: note.title,
      date: note.date,
      excerpt: textOf(note).slice(0, 180),
      content: textOf(note),
      attachment: undefined as Attachment | undefined,
    })),
    ...workspace.notes.flatMap(note => note.attachments.map(attachment => ({
      id: `${note.id}:${attachment.id}`,
      kind: 'file' as const,
      label: attachment.name,
      date: note.date,
      excerpt: attachment.description?.slice(0, 180) || attachment.extractedText?.slice(0, 180) || `Attached to ${note.title}`,
      content: `${attachment.name}\n${attachment.description || ''}\n${attachment.extractedText || ''}`,
      attachment,
    }))),
    ...workspace.chats.map(chat => ({
      id: chat.id,
      kind: 'chat' as const,
      label: chat.title,
      date: undefined,
      excerpt: chat.messages.map(message => message.content).join(' ').slice(0, 180),
      content: chat.messages.map(message => message.content).join(' '),
      attachment: undefined as Attachment | undefined,
    })),
    ...(workspace.tasks || []).map(task => ({
      id: task.id,
      kind: 'task' as const,
      label: task.title,
      date: task.date,
      excerpt: `${task.label} · ${task.completedAt ? 'Completed' : 'Open'}`,
      content: `${task.title} ${task.label}`,
      attachment: undefined as Attachment | undefined,
    })),
  ].filter(item => item.content.toLocaleLowerCase().includes(query))
    .sort((a, b) => a.content.toLocaleLowerCase().indexOf(query) - b.content.toLocaleLowerCase().indexOf(query));
}
