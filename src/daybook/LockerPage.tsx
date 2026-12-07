import { useEffect, useRef, useState } from 'react';
import type { Account, Note, Workspace } from './model';
import { createLocker, unlockLocker, sealLocker, moveToLocker } from './locker';
import { downloadFile, hashFile, uploadFile, deletePrivateFile, saveBlob } from './drive';

export default function LockerPage({ workspace, account, pendingId, privacyBusy, onBusy, commit, persist, moved }: { workspace: Workspace; account: Account; pendingId: string | null; privacyBusy: boolean; onBusy?(busy:boolean):void; commit(workspace: Workspace): void; persist(workspace: Workspace): Promise<Workspace>; moved(): void }) {
  const [pin, setPin] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const [key, setKey] = useState<CryptoKey | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Note | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const generation = useRef(0);
  const openedRevision = useRef<string | null>(null);
  const lock = () => { generation.current++; setKey(null); setNotes([]); setDraft(null); setSelected(null); setPin(''); };
  useEffect(() => {
    if (key && openedRevision.current !== workspace.locker?.iv) { lock(); setError('Locker changed during sync. Unlock again to load its latest notes.'); }
  }, [workspace.locker?.iv]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) lock(); };
    const idle = () => { clearTimeout(timer.current); timer.current = setTimeout(lock, 5 * 60_000); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pointerdown', idle); window.addEventListener('keydown', idle); idle();
    return () => { generation.current++; document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pointerdown', idle); window.removeEventListener('keydown', idle); clearTimeout(timer.current); };
  }, []);
  async function run(action: () => Promise<void>) { setBusy(true); onBusy?.(true); setError(''); try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Locker operation failed.'); } finally { setBusy(false); onBusy?.(false); } }
  async function open() {
    const current = generation.current;
    if (workspace.locker) { const result = await unlockLocker(pin, workspace.locker); if (current !== generation.current || document.hidden) return; openedRevision.current = workspace.locker.iv; setKey(result.key); setNotes(result.notes); }
    else { const result = await createLocker(pin); if (current !== generation.current || document.hidden) return; openedRevision.current = result.envelope.iv; commit({ ...workspace, locker: result.envelope }); setKey(result.key); }
    setPin('');
  }
  async function save(next: Note[]) {
    if (!key || !workspace.locker) return;
    if (openedRevision.current !== workspace.locker.iv) throw new Error('Unlock the latest locker before saving.');
    const currentGeneration = generation.current;
    const locker = await sealLocker(key, next, workspace.locker);
    const removed = notes.flatMap(note => note.attachments).filter(file => !next.some(note => note.attachments.some(other => other.hash === file.hash)));
    const nextWorkspace = { ...workspace, locker, lockerFiles: workspace.lockerFiles?.filter(file => !removed.some(item => item.hash === file.hash)), deletedLockerFileHashes: [...new Set([...(workspace.deletedLockerFileHashes || []), ...removed.map(file => file.hash)])] };
    openedRevision.current = locker.iv;
    if (removed.length) await persist(nextWorkspace); else commit(nextWorkspace);
    if (currentGeneration === generation.current && !document.hidden) { setNotes(next); setDraft(null); setSelected(null); }
    for (const file of removed) await deletePrivateFile(account, workspace.lockerFiles?.find(item => item.hash === file.hash)?.driveId || file.driveId);
  }
  async function move() {
    if (privacyBusy) throw new Error('Wait for the current AI or file operation to finish before moving this note.');
    if (!key || !workspace.locker || !pendingId) return;
    if (openedRevision.current !== workspace.locker.iv) throw new Error('Unlock the latest locker before moving a note.');
    const currentGeneration = generation.current;
    const note = workspace.notes.find(item => item.id === pendingId);
    if (!note) return;
    const encryptedFiles = [];
    const registry = [];
    for (const attachment of note.attachments) {
      const blob = await downloadFile(account, attachment);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await blob.arrayBuffer());
      const file = new File([iv, cipher], 'encrypted-locker-file', { type: 'application/octet-stream' });
      const uploaded = await uploadFile(account, file, await hashFile(file));
      registry.push(uploaded);
      encryptedFiles.push({ ...uploaded, name: attachment.name, mime: attachment.mime });
    }
    const safeNote = { ...note, attachments: [] };
    const next = await moveToLocker({ ...workspace, notes: workspace.notes.map(item => item.id === note.id ? safeNote : item) }, note.id, key, notes, workspace.locker);
    const privateNote = { ...note, locked: true, attachments: encryptedFiles };
    next.locker = await sealLocker(key, [...notes, privateNote], workspace.locker);
    // Clear old AI excerpts too; providers cannot retract content already sent before locking.
    next.chats = [];
    next.results = [];
    next.deletedResultIds = [...new Set([...(workspace.deletedResultIds || []), ...(workspace.results || []).map(result=>result.id)])];
    next.deletedChatIds = [...new Set([...(workspace.deletedChatIds || []), ...workspace.chats.map(chat => chat.id)])];
    next.lockerFiles = [...(workspace.lockerFiles || []), ...registry];
    openedRevision.current = next.locker.iv;
    const persisted = await persist(next); if (currentGeneration === generation.current && !document.hidden) setNotes([...notes, privateNote]); moved();
    // Existing originals can be shared by other notes. Remove only unreferenced originals.
    for (const file of note.attachments) if (!persisted.notes.some(item => item.attachments.some(other => other.driveId === file.driveId))) {
      try { await deletePrivateFile(account, file.driveId); } catch { setError('Note encrypted. An original attachment could not be deleted in Drive; reconnect and remove that original manually.'); }
    }
  }
  async function download(note: Note, id: string) {
    if (!key) return;
    const file = note.attachments.find(item => item.id === id)!;
    const stored = workspace.lockerFiles?.find(item => item.hash === file.hash) || file;
    const data = new Uint8Array(await (await downloadFile(account, stored)).arrayBuffer());
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
    saveBlob(new Blob([plain], { type: file.mime }), file.name);
  }
  return <section className="locker-page"><p className="eyebrow">Private by design</p><h1>A little space, just for you.</h1><p className="hint">Locker text and attachments are encrypted with your PIN. They are excluded from AI, suggestions, search and notebook imports. Unlocking stays in memory and expires after five minutes of inactivity or when you hide this tab.</p>
    {error && <p role="alert" className="error">{error}</p>}
    {!key ? <form className="paper-card pin-card" onSubmit={event => { event.preventDefault(); run(open); }}><span className="locker-symbol" aria-hidden="true">▣</span><h2>{workspace.locker ? 'Unlock your locker' : 'Create your private locker'}</h2><p>Use at least 8 digits. A longer PIN offers better protection. There is no PIN recovery; keep it safe.</p><input autoComplete="off" type="password" inputMode="numeric" aria-label="Locker PIN" value={pin} onChange={event => setPin(event.target.value)} required minLength={8} /><button className="primary" disabled={busy}>{busy ? 'Opening…' : workspace.locker ? 'Unlock' : 'Create locker'}</button></form> : <>
      <div className="heading-actions"><button className="primary" disabled={busy || !!draft} onClick={() => setDraft({ id: crypto.randomUUID(), title: '', body: '', attachments: [], locked: true, updatedAt: new Date().toISOString() })}>＋ Private note</button><button className="quiet" onClick={lock}>Lock now</button></div>
      {pendingId && <div className="paper-card"><h2>Move diary to locker</h2><p>The note and its attachments will be encrypted. Existing chats and saved AI results will be cleared to remove old excerpts. Content previously sent to a provider cannot be recalled.</p><button className="primary" disabled={busy || privacyBusy} onClick={() => run(move)}>{busy ? 'Encrypting…' : 'Encrypt and move'}</button></div>}
      <div className="note-grid">{notes.map(note => <button className="paper-card note-tile" key={note.id} disabled={busy} onClick={() => { setSelected(note.id); setDraft(note); }}><small>{note.date || 'Private note'}</small><h2>{note.title || 'Untitled'}</h2><p>{note.body.slice(0, 150)}</p></button>)}</div>
      {draft && <form className="paper-card private-editor" onSubmit={event => { event.preventDefault(); run(() => save([...notes.filter(note => note.id !== draft.id), { ...draft, updatedAt: new Date().toISOString() }])); }}><label>Title<input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label><label>Private text<textarea value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>{draft.attachments.map(file => <button type="button" className="quiet" key={file.id} onClick={() => run(() => download(draft, file.id))}>Download {file.name}</button>)}<div className="heading-actions"><button className="primary" disabled={busy}>Save encrypted</button><button type="button" className="quiet" onClick={() => setDraft(null)}>Cancel</button>{selected && <button type="button" className="quiet" disabled={busy} onClick={() => { if (confirm('Delete this private note?')) run(() => save(notes.filter(note => note.id !== draft.id))); }}>Delete note</button>}</div></form>}
    </>}
  </section>;
}
