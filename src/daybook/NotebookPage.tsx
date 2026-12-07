import { useEffect, useState } from 'react';
import type { Account, Notebook, NotebookSource, Workspace } from './model';
import { askLibrary, extractText, ProviderSettings } from './ai';
import { ensureNotebookFolder, hashFile, trashDriveItem, uploadFile } from './drive';
import { localRequest, localTranscribe, sourceAudio } from './local';
import { browserInference } from './browser-ai';
import { sourceUrls } from './retrieval';

export default function NotebookPage({ workspace, account, provider, getWorkspace, commit }: { workspace: Workspace; account: Account; provider: ProviderSettings; getWorkspace(): Workspace; commit(workspace: Workspace): void }) {
  const [id, setId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [links, setLinks] = useState('');
  const [deviceStatus, setDeviceStatus] = useState('Ready to load on this device.');
  useEffect(() => { const status = (event: Event) => setDeviceStatus((event as CustomEvent<string>).detail); window.addEventListener('daybook-inference', status); return () => window.removeEventListener('daybook-inference', status); }, []);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [translate, setTranslate] = useState(false);
  const [spokenLanguage, setSpokenLanguage] = useState('en');
  const [semantic, setSemantic] = useState(sessionStorage.getItem('daybook:local-semantic') === '1');
  const book = workspace.notebooks?.find(item => item.id === id);
  async function run(label: string, action: () => Promise<void>) { setBusy(label); setError(''); try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Notebook operation failed.'); } finally { setBusy(''); } }
  function update(next: Notebook) { const current = getWorkspace(); if (!current.notebooks?.some(item => item.id === next.id)) throw new Error('Notebook was removed.'); commit({ ...current, notebooks: current.notebooks.map(item => item.id === next.id ? next : item), updatedAt: next.updatedAt }); }
  async function create() {
    if (!title.trim()) return;
    const folderId = await ensureNotebookFolder(account, title.trim());
    const next = { id: crypto.randomUUID(), title: title.trim(), folderId, sources: [], updatedAt: new Date().toISOString() };
    const current = getWorkspace(); commit({ ...current, notebooks: [...(current.notebooks || []), next] }); setId(next.id); setTitle(''); setAnswer('');
  }
  async function addSource(source: Omit<NotebookSource, 'id' | 'updatedAt'>) {
    const current = getWorkspace().notebooks?.find(item => item.id === id);
    if (!current) throw new Error('Select a notebook first.');
    if (!source.text.trim()) throw new Error(`No readable text found in ${source.title}. Import a transcript or a supported file instead.`);
    const transcript = new File([source.text], `${source.title.replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 100)}.txt`, { type: 'text/plain' });
    const attachment = source.attachment || await uploadFile(account, transcript, await hashFile(transcript), undefined, current.folderId);
    update({ ...current, sources: [...current.sources, { ...source, attachment, id: crypto.randomUUID(), updatedAt: new Date().toISOString() }], updatedAt: new Date().toISOString() });
  }
  async function importLinks() {
    for (const url of sourceUrls(links)) {
      let cursor: number | null = 0;
      do {
        setBusy('Expanding links…');
        const expanded = await localRequest('/expand', { url, cursor }, account);
        for (let index = 0; index < expanded.urls.length; index++) {
          const link = expanded.urls[index];
          if (getWorkspace().notebooks?.find(item => item.id === id)?.sources.some(source => source.url === link)) continue;
          setBusy(`Reading source ${(cursor || 0) + index + 1}…`);
          const data = await localRequest('/extract', { url: link, translate, language: spokenLanguage }, account);
          const text = data.audioTicket ? await localTranscribe(await sourceAudio(data.audioTicket, account), translate, spokenLanguage) : data.text;
          await addSource({ title: data.title || link, text, url: link });
        }
        cursor = expanded.nextCursor ?? null;
      } while (cursor !== null);
    }
    setLinks('');
  }
  async function importFiles(files: File[]) {
    for (const file of files) {
      setBusy(`Reading ${file.name}…`);
      const text = file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|webm|mp4)$/i.test(file.name) ? await localTranscribe(file, translate, spokenLanguage) : await extractText(file, undefined, Number.MAX_SAFE_INTEGER);
      if (!text.trim()) throw new Error(`${file.name}: unsupported or empty format. Use PDF, DOCX, XLSX, PPTX, text, images or audio.`);
      const attachment = await uploadFile(account, file, await hashFile(file), undefined, book!.folderId);
      try { await addSource({ title: file.name, text, attachment }); }
      catch (cause) { await trashDriveItem(account, attachment.driveId).catch(() => undefined); throw cause; }
    }
  }
  function scoped(sources: NotebookSource[]): Workspace {
    return { version: 1, notes: sources.map(source => ({ id: source.id, title: source.title, body: source.text, attachments: [], updatedAt: source.updatedAt })), tasks: [], deletedTaskIds: [], chats: [], updatedAt: new Date().toISOString() };
  }
  async function ask(all = false) {
    const sources = book!.sources.filter(source => !selected.length || selected.includes(source.id));
    if (!sources.length) throw new Error('Add at least one source first.');
    const prompt = question.trim() || 'Summarize the key ideas, evidence, limitations and actionable takeaways.';
    const chat = { id: crypto.randomUUID(), title: 'Notebook', messages: [], updatedAt: new Date().toISOString() };
    if (!all) { setAnswer((await askLibrary(scoped(sources), chat, prompt, provider)).answer); return; }
    const summaries: NotebookSource[] = [];
    for (const source of sources) {
      const chunks = source.text.match(/[\s\S]{1,10000}/g) || [];
      for (let index = 0; index < chunks.length; index++) {
        setBusy(`Analyzing ${source.title}, part ${index + 1}/${chunks.length}…`);
        // Four passages fit inside the retrieval budget, so every character of this chunk is sent.
        const reply = await askLibrary(scoped([{ ...source, text: chunks[index] }]), chat, `Analyze this entire source excerpt for this goal: ${prompt}. Preserve important facts and uncertainty.`, provider, Number.MAX_SAFE_INTEGER);
        summaries.push({ ...source, id: `${source.id}-${index}`, text: reply.answer });
      }
    }
    // Hierarchical reduction keeps all summaries in scope without overflowing a model context.
    while (summaries.reduce((sum, source) => sum + source.text.length, 0) > 15000) {
      const previous = summaries.splice(0);
      for (let index = 0; index < previous.length; index += 3) {
        const group = previous.slice(index, index + 3);
        const reply = await askLibrary(scoped(group), chat, `Consolidate all supplied findings for: ${prompt}. Preserve source titles, disagreements and uncertainty. Keep under 1500 characters.`, provider, Number.MAX_SAFE_INTEGER);
        summaries.push({ ...group[0], text: reply.answer });
      }
    }
    setAnswer((await askLibrary(scoped(summaries), chat, `${prompt}\nSynthesize the source analyses and name source titles. Distinguish evidence from inference.`, provider, Number.MAX_SAFE_INTEGER)).answer);
  }
  return <section><p className="eyebrow">Your research desk</p><h1>Notebook</h1><p className="hint">Collect sources, follow connections, ask better questions. Each notebook has its own folder in Google Drive → CUSTOM NOTEBOOKS. AI sees only the selected notebook sources.</p>
    {error && <p className="error" role="alert">{error}</p>}{busy && <p role="status">{busy}</p>}
    <details className="paper-card helper-settings" open><summary>On-device tools</summary><p>One click loads the speech model inside your browser. No installation, terminal, local server or connection token. Model downloads are cached when your browser allows it; first use needs an internet connection.</p><button className="primary" disabled={!!busy} onClick={() => run('Preparing on-device tools…', async () => { await browserInference('speech', { warmup: true }); })}>Enable on-device tools</button><p className="hint" role="status">{deviceStatus}</p><label>Spoken language<select aria-label="Notebook spoken language" value={spokenLanguage} onChange={event => setSpokenLanguage(event.target.value)}><option value="en">English</option><option value="te">Telugu</option><option value="hi">Hindi</option><option value="ta">Tamil</option><option value="es">Spanish</option><option value="fr">French</option><option value="de">German</option><option value="ar">Arabic</option><option value="ja">Japanese</option><option value="ko">Korean</option><option value="zh">Chinese</option></select></label><label><input type="checkbox" checked={translate} onChange={event => setTranslate(event.target.checked)} /> Translate speech to English</label><label><input type="checkbox" checked={semantic} onChange={event => { setSemantic(event.target.checked); sessionStorage.setItem('daybook:local-semantic', event.target.checked ? '1' : '0'); }} /> On-device neural preprocessing before AI</label><p className="hint">Works in compatible modern browsers on Android, Windows, Linux and macOS. Available memory, audio formats and browser restrictions vary. Large recordings may need splitting. Your AI provider key is still entered in Settings.</p></details>
    <div className="notebook-layout"><aside className="paper-card"><form onSubmit={event => { event.preventDefault(); run('Creating Drive folder…', create); }}><label htmlFor="notebook-name">New notebook</label><input id="notebook-name" value={title} onChange={event => setTitle(event.target.value)} placeholder="A topic you’re curious about" required /><button className="primary" disabled={!!busy}>＋ Create notebook</button></form>{workspace.notebooks?.map(item => <button disabled={!!busy} className={`list-row ${item.id === id ? 'active' : ''}`} key={item.id} onClick={() => { setId(item.id); setSelected([]); setAnswer(''); }}>{item.title}<small>{item.sources.length} sources</small></button>)}</aside>
      <div className="paper-card notebook-main">{!book ? <div className="empty-state"><span aria-hidden="true">▤</span><h2>Every good idea starts somewhere.</h2><p>Create a notebook, then add links, documents or recordings.</p></div> : <><div className="heading-row"><h2>{book.title}</h2><button className="quiet" disabled={!!busy} onClick={() => { if (confirm(`Move “${book.title}” and all its files to Google Drive Trash?`)) run('Deleting notebook…', async () => { await trashDriveItem(account, book.folderId); const current = getWorkspace(); commit({ ...current, notebooks: current.notebooks?.filter(item => item.id !== book.id), deletedNotebookIds: [...(current.deletedNotebookIds || []), book.id] }); setId(null); }); }}>Delete notebook</button></div>
      <label htmlFor="source-links">Website, YouTube video or playlist links</label><textarea id="source-links" value={links} onChange={event => setLinks(event.target.value)} placeholder="Paste links separated by spaces or new lines" /><div className="heading-actions"><button className="primary" disabled={!!busy || !links.trim()} onClick={() => run('Importing sources…', importLinks)}>Import links</button><label className="quiet">＋ Upload files<input aria-label="Upload notebook files" type="file" multiple disabled={!!busy} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; run('Reading files…', () => importFiles(files)); }} /></label></div>
      <p className="hint">Playlists expand to their video links. Captions are preferred; when unavailable, your browser transcribes available audio. Imports run sequentially, report failures and keep completed sources. No source-count cap is imposed; device storage and service limits still apply.</p>
      <div className="source-list">{book.sources.map(source => <article key={source.id}><label><input type="checkbox" checked={selected.includes(source.id)} onChange={event => setSelected(event.target.checked ? [...selected, source.id] : selected.filter(value => value !== source.id))} />{source.title}<small>{source.text.length.toLocaleString()} characters</small></label><details><summary>Read transcript / extracted text</summary><pre>{source.text}</pre></details><button className="text-button" disabled={!!busy} onClick={() => { if (confirm('Delete this source and its file from Drive?')) run('Deleting source…', async () => { if (source.attachment) await trashDriveItem(account, source.attachment.driveId); update({ ...book, sources: book.sources.filter(item => item.id !== source.id), deletedSourceIds: [...(book.deletedSourceIds || []), source.id], updatedAt: new Date().toISOString() }); }); }}>Delete source</button></article>)}</div>
      <form onSubmit={event => { event.preventDefault(); run('Searching sources…', () => ask()); }}><label htmlFor="notebook-question">Ask your sources</label><textarea id="notebook-question" value={question} onChange={event => setQuestion(event.target.value)} placeholder="What connects these ideas?" /><p className="hint">{selected.length ? `${selected.length} selected sources` : 'All sources'} · Ask retrieves relevant passages. Analyze all reads every text chunk and can use many API requests.</p><div className="heading-actions"><button className="primary" disabled={!!busy || !provider.key}>Ask</button><button className="quiet" type="button" disabled={!!busy || !provider.key} onClick={() => run('Analyzing all content…', () => ask(true))}>Analyze all content</button></div></form>{answer && <article className="insight-response" aria-live="polite">{answer}</article>}</> }</div>
    </div></section>;
}
