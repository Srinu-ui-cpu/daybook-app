import JSZip from 'jszip';
import { argon2id } from 'hash-wasm';
import { Account, Workspace, mergeWorkspaces } from './model';
import { downloadFile, ensureNotebookFolder, hashFile, saveBlob, uploadFile } from './drive';

const filesOf = (workspace: Workspace) => [...workspace.notes.flatMap(note => note.attachments), ...(workspace.lockerFiles || []), ...(workspace.notebooks || []).flatMap(book => book.sources.flatMap(source => source.attachment ? [source.attachment] : []))];

const MAGIC = 'DAYBOOK2';
const OLD_MAGIC = 'DAYBOOK1';
const ITERATIONS = 600_000;

async function deriveLegacy(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function derive(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const bytes = await argon2id({
    password: passphrase,
    salt,
    parallelism: 1,
    iterations: 3,
    memorySize: 64 * 1024,
    hashLength: 32,
    outputType: 'binary',
  }) as Uint8Array;
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function exportBackup(account: Account, workspace: Workspace, passphrase: string): Promise<void> {
  if (passphrase.length < 16) throw new Error('Use a backup passphrase of at least 16 characters.');
  const archive = new JSZip();
  archive.file('workspace.json', JSON.stringify(workspace));
  const seen = new Set<string>();
  for (const attachment of filesOf(workspace)) {
      if (seen.has(attachment.hash)) continue;
      seen.add(attachment.hash);
      const original = await downloadFile(account, attachment);
      if (await hashFile(original) !== attachment.hash) throw new Error(`File integrity check failed for ${attachment.name}.`);
      archive.file(`files/${attachment.hash}`, original);
  }
  const zip = await archive.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(passphrase, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, zip);
  const output = new Uint8Array(8 + salt.length + nonce.length + ciphertext.byteLength);
  output.set(new TextEncoder().encode(MAGIC));
  output.set(salt, 8);
  output.set(nonce, 24);
  output.set(new Uint8Array(ciphertext), 36);
  saveBlob(new Blob([output], { type: 'application/octet-stream' }), `daybook-${new Date().toISOString().slice(0, 10)}.daybook`);
}

export async function restoreBackup(
  account: Account,
  file: File,
  passphrase: string,
  current: Workspace,
): Promise<Workspace> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const version = new TextDecoder().decode(bytes.slice(0, 8));
  if (version !== MAGIC && version !== OLD_MAGIC) throw new Error('This is not a Daybook backup.');
  const salt = bytes.slice(8, 24);
  const nonce = bytes.slice(24, 36);
  const key = version === MAGIC ? await derive(passphrase, salt) : await deriveLegacy(passphrase, salt);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, bytes.slice(36));
  } catch {
    throw new Error('Wrong passphrase or damaged backup.');
  }
  const archive = await JSZip.loadAsync(plaintext);
  const manifestFile = archive.file('workspace.json');
  if (!manifestFile) throw new Error('Backup is missing its workspace manifest.');
  const imported = JSON.parse(await manifestFile.async('string')) as Workspace;
  if (imported.version !== 1 || !Array.isArray(imported.notes) || !Array.isArray(imported.chats)) {
    throw new Error('Backup format is unsupported.');
  }
  if (current.locker && imported.locker && current.locker.ciphertext !== imported.locker.ciphertext) throw new Error('This backup has a different locker. Restore it into an empty workspace to avoid replacing private notes.');
  const existingHashes = new Map(filesOf(current).map(item => [item.hash, item]));
  const importedHashes = new Map([...imported.notes.flatMap(note => note.attachments), ...(imported.lockerFiles || [])].map(item => [item.hash, item]));
  const remapped = new Map<string, string>();
  for (const [hash, attachment] of importedHashes) {
    const existing = existingHashes.get(hash);
    if (existing) {
      remapped.set(hash, existing.driveId);
      continue;
    }
    const original = archive.file(`files/${hash}`);
    if (!original) throw new Error(`Backup is missing ${attachment.name}.`);
    const blob = await original.async('blob');
    if (await hashFile(blob) !== hash) throw new Error(`Backup file checksum failed for ${attachment.name}.`);
    const uploaded = await uploadFile(account, new File([blob], attachment.name, { type: attachment.mime }), hash);
    remapped.set(hash, uploaded.driveId);
  }
  const notes = imported.notes.map(note => {
    const ids = new Map(note.attachments.map(attachment => [attachment.id, crypto.randomUUID()]));
    return {
      ...note,
      body: note.body.replace(/\{\{daybook-file:([^}]+)\}\}/g, (match, id: string) => ids.has(id) ? `{{daybook-file:${ids.get(id)}}}` : match),
      attachments: note.attachments.map(attachment => ({
        ...attachment,
        driveId: remapped.get(attachment.hash)!,
        id: ids.get(attachment.id)!,
      })),
    };
  });
  const notebooks = [];
  for (const book of imported.notebooks || []) {
    const folderId = await ensureNotebookFolder(account, book.title);
    const sources = [];
    for (const source of book.sources) {
      let attachment = source.attachment;
      if (attachment) {
        const original = archive.file(`files/${attachment.hash}`)!;
        if (!original) throw new Error(`Backup is missing ${attachment.name}.`);
        const blob = await original.async('blob');
        if (await hashFile(blob) !== attachment.hash) throw new Error(`Backup file checksum failed for ${attachment.name}.`);
        const uploaded = await uploadFile(account, new File([blob], attachment.name, { type: attachment.mime }), attachment.hash, undefined, folderId);
        attachment = { ...attachment, driveId: uploaded.driveId };
      }
      sources.push({ ...source, attachment });
    }
    notebooks.push({ ...book, folderId, sources });
  }
  return mergeWorkspaces(current, {
    ...imported,
    version: 1,
    notes: [...current.notes.filter(note => !notes.some(item => item.id === note.id)), ...notes],
    chats: [...current.chats.filter(chat => !imported.chats.some(item => item.id === chat.id)), ...imported.chats],
    tasks: [...(current.tasks || []).filter(task => !(imported.tasks || []).some(item => item.id === task.id)), ...(imported.tasks || [])]
      .filter(task => !(current.deletedTaskIds || []).includes(task.id) && !(imported.deletedTaskIds || []).includes(task.id)),
    deletedTaskIds: [...new Set([...(current.deletedTaskIds || []), ...(imported.deletedTaskIds || [])])],
    notebooks,
    lockerFiles: (imported.lockerFiles || []).map(file => ({ ...file, driveId: remapped.get(file.hash)! })),
    updatedAt: new Date().toISOString(),
  });
}
