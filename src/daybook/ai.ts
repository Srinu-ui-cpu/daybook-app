import { Chat, Note, Workspace, textOf } from './model';
import JSZip from 'jszip';

export type Provider = 'openai' | 'gemini' | 'groq';

export type ProviderSettings = {
  provider: Provider;
  key: string;
  model: string;
};

export function loadProvider(): ProviderSettings {
  const raw = sessionStorage.getItem('daybook:provider');
  return raw ? JSON.parse(raw) as ProviderSettings : { provider: 'gemini', key: '', model: 'gemini-2.5-flash' };
}

export function saveProvider(settings: ProviderSettings): void {
  sessionStorage.setItem('daybook:provider', JSON.stringify(settings));
}

export async function extractText(file: File): Promise<string> {
  if (file.type.startsWith('text/') || /\.(md|csv|json|txt|html|xml|yaml|yml|log)$/i.test(file.name)) {
    return (await file.text()).slice(0, 150_000);
  }
  if (/\.(docx|xlsx|pptx)$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const paths = Object.keys(zip.files).filter(path =>
      /^word\/(document|header\d+|footer\d+)\.xml$/.test(path) ||
      /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(path) ||
      /^ppt\/slides\/slide\d+\.xml$/.test(path),
    );
    const chunks: string[] = [];
    for (const path of paths) {
      const xml = new DOMParser().parseFromString(await zip.file(path)!.async('string'), 'application/xml');
      const text = Array.from(xml.getElementsByTagName('*'))
        .filter(node => ['t', 'v'].includes(node.localName) && node.textContent)
        .map(node => node.textContent).join(' ');
      chunks.push(`${path}: ${text}`);
      if (chunks.join('').length > 150_000) break;
    }
    return chunks.join('\n').slice(0, 150_000);
  }
  if (file.type === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const document = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(`Page ${pageNumber}: ${content.items.map(item => 'str' in item ? item.str : '').join(' ')}`);
      if (pages.join('').length > 150_000) break;
    }
    return pages.join('\n');
  }
  return '';
}

function relevantSources(workspace: Workspace, question: string, activeChatId: string) {
  const words = question.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  const chunk = (content: string) => content.match(/[\s\S]{1,2500}/g) || [''];
  const items = [
    ...workspace.notes.flatMap(note => chunk(textOf(note)).map((content, index) => ({
      label: `${note.date ? `Diary ${note.date}` : note.title}${index ? ` part ${index + 1}` : ''}`,
      noteId: note.id,
      chatId: undefined as string | undefined,
      content,
      updatedAt: note.updatedAt,
    }))),
    ...workspace.chats.filter(chat => chat.id !== activeChatId).flatMap(chat => chunk(chat.messages.map(message => message.content).join('\n')).map((content, index) => ({
      label: `Chat ${chat.title}${index ? ` part ${index + 1}` : ''}`,
      noteId: undefined as string | undefined,
      chatId: chat.id,
      content,
      updatedAt: chat.updatedAt,
    }))),
  ];
  return items.map(item => ({
    ...item,
    score: words.reduce((score, word) => score + (item.content.toLocaleLowerCase().includes(word) ? 1 : 0), 0),
  })).sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12)
    .map(item => ({ ...item, content: item.content }));
}

export async function askLibrary(
  workspace: Workspace,
  chat: Chat,
  question: string,
  settings: ProviderSettings,
) {
  if (!settings.key.trim()) throw new Error('Add your provider key in Settings first.');
  const sources = relevantSources(workspace, question, chat.id);
  const context = sources.map((item, index) => `[${index + 1}] ${item.label}\n${item.content}`).join('\n\n');
  const history = chat.messages.slice(-12).map(message => `${message.role}: ${message.content}`).join('\n');
  const prompt = `Use the supplied library excerpts to answer. Cite source numbers like [1]. Say when the library does not contain enough information.\n\nLIBRARY:\n${context || '(No relevant indexed excerpts)'}\n\nCONVERSATION:\n${history}\nuser: ${question}`;
  let answer: string;
  if (settings.provider === 'gemini') {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent?key=${encodeURIComponent(settings.key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'Gemini request failed.');
    answer = result.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('') || '';
  } else {
    const endpoint = settings.provider === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://api.groq.com/openai/v1/chat/completions';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: settings.model, messages: [{ role: 'user', content: prompt }] }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'AI request failed.');
    answer = result.choices?.[0]?.message?.content || '';
  }
  if (!answer) throw new Error('The provider returned an empty response.');
  return {
    answer,
    sources: sources.map(item => ({ noteId: item.noteId, chatId: item.chatId, label: item.label })),
  };
}

export function noteLinks(note: Note, workspace: Workspace): Note[] {
  const titles = Array.from(note.body.matchAll(/\[\[([^\]]+)\]\]/g)).map(match => match[1].toLocaleLowerCase());
  return workspace.notes.filter(candidate => titles.includes(candidate.title.toLocaleLowerCase()));
}

export function backlinks(note: Note, workspace: Workspace): Note[] {
  const target = `[[${note.title}]]`.toLocaleLowerCase();
  return workspace.notes.filter(candidate => candidate.id !== note.id && candidate.body.toLocaleLowerCase().includes(target));
}
