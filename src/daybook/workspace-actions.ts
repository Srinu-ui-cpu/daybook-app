import type { AIResult, Chat, Workspace } from './model';
const unique = (ids: string[]) => [...new Set(ids)];
export function removeNote(workspace: Workspace, id: string): Workspace {
  const results = (workspace.results || []).filter(result => result.noteId === id);
  return { ...workspace, notes: workspace.notes.filter(note => note.id !== id), deletedNoteIds: unique([...(workspace.deletedNoteIds || []), id]), results: (workspace.results || []).filter(result => result.noteId !== id), deletedResultIds: unique([...(workspace.deletedResultIds || []), ...results.map(result => result.id)]), updatedAt: new Date().toISOString() };
}
export function removeChat(workspace: Workspace, id: string): Workspace {
  return { ...workspace, chats: workspace.chats.filter(chat => chat.id !== id), deletedChatIds: unique([...(workspace.deletedChatIds || []), id]), updatedAt: new Date().toISOString() };
}
export function removeMessage(workspace: Workspace, chatId: string, messageId: string): Workspace {
  return { ...workspace, chats: workspace.chats.map(chat => {
    if (chat.id !== chatId) return chat;
    const index = chat.messages.findIndex(message => message.id === messageId);
    if (index < 0) return chat;
    let end = index + 1;
    if (chat.messages[index].role === 'user') while (end < chat.messages.length && chat.messages[end].role === 'assistant') end++;
    const deleted = chat.messages.slice(index,end).map(message => message.id);
    return { ...chat, messages: chat.messages.filter(message => !deleted.includes(message.id)), deletedMessageIds: unique([...(chat.deletedMessageIds || []), ...deleted]), updatedAt: new Date().toISOString() };
  }), updatedAt: new Date().toISOString() };
}
export function trimChatAt(chat: Chat, index: number): Chat {
  return { ...chat, messages: chat.messages.slice(0,index), deletedMessageIds: unique([...(chat.deletedMessageIds || []), ...chat.messages.slice(index).map(message => message.id)]) };
}
export function saveResult(workspace: Workspace, result: AIResult): Workspace {
  if (result.noteId && workspace.deletedNoteIds?.includes(result.noteId)) throw new Error('This diary entry was deleted. Its AI result cannot be saved.');
  if (workspace.deletedResultIds?.includes(result.id)) throw new Error('This saved result was deleted. Generate a new result to save it again.');
  return { ...workspace, results: [result, ...(workspace.results || []).filter(item => item.id !== result.id)], updatedAt: new Date().toISOString() };
}
export function removeResult(workspace: Workspace, id: string): Workspace {
  return { ...workspace, results: (workspace.results || []).filter(result => result.id !== id), deletedResultIds: unique([...(workspace.deletedResultIds || []),id]), updatedAt: new Date().toISOString() };
}
