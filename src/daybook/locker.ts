import type { Note, Workspace } from './model';

type Envelope = NonNullable<Workspace['locker']>;
const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
async function derive(pin: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: salt as BufferSource }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function sealLocker(key: CryptoKey, notes: Note[], envelope: Envelope): Promise<Envelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(notes)));
  return { salt: envelope.salt, iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)), updatedAt: new Date().toISOString(), ancestors: [...(envelope.ancestors || []), ...(envelope.iv ? [envelope.iv] : [])] };
}
export async function createLocker(pin: string) {
  if (!/^\d{8,}$/.test(pin)) throw new Error('Use a PIN with at least 8 digits. A longer PIN is harder to guess.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(pin, salt);
  const envelope = await sealLocker(key, [], { salt: encode(salt), iv: '', ciphertext: '', updatedAt: '' });
  return { key, envelope };
}
export async function unlockLocker(pin: string, envelope: Envelope) {
  try {
    const key = await derive(pin, decode(envelope.salt));
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope.iv) as BufferSource }, key, decode(envelope.ciphertext) as BufferSource);
    return { key, notes: JSON.parse(new TextDecoder().decode(plaintext)) as Note[] };
  } catch { throw new Error('Incorrect PIN or damaged locker. Your encrypted notes have not been changed.'); }
}
export async function moveToLocker(workspace: Workspace, id: string, key: CryptoKey, privateNotes: Note[], envelope: Envelope): Promise<Workspace> {
  const note = workspace.notes.find(item => item.id === id);
  if (!note) throw new Error('This note is no longer available.');
  if (note.attachments.length) throw new Error('Remove attachments before moving this note. Drive attachments are not encrypted by the text locker.');
  return { ...workspace, notes: workspace.notes.filter(item => item.id !== id), deletedNoteIds: [...new Set([...(workspace.deletedNoteIds || []), id])], locker: await sealLocker(key, [...privateNotes, { ...note, locked: true }], envelope), updatedAt: new Date().toISOString() };
}
