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

export type Workspace = {
  version: 1;
  notes: Note[];
  chats: Chat[];
  updatedAt: string;
};

export type Account = {
  id: string;
  email: string;
  name: string;
  picture?: string;
  token: string;
  expiresAt: number;
  manifestId?: string;
  folderId?: string;
};

export const emptyWorkspace = (): Workspace => ({
  version: 1,
  notes: [],
  chats: [],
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

export function loadCached(accountId: string): Workspace {
  try {
    const data = localStorage.getItem(cacheKey(accountId));
    return data ? JSON.parse(data) as Workspace : emptyWorkspace();
  } catch {
    return emptyWorkspace();
  }
}

export function cacheWorkspace(accountId: string, workspace: Workspace): void {
  try {
    localStorage.setItem(cacheKey(accountId), JSON.stringify(workspace));
  } catch {
    // Device cache is optional; Google Drive remains the source of truth.
    try { localStorage.removeItem(cacheKey(accountId)); } catch { /* storage may be disabled */ }
  }
}

export function textOf(note: Note): string {
  return [
    note.title,
    note.body,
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
  ].filter(item => item.content.toLocaleLowerCase().includes(query))
    .sort((a, b) => a.content.toLocaleLowerCase().indexOf(query) - b.content.toLocaleLowerCase().indexOf(query));
}
