import type { Account } from './model';
import { accessToken } from './drive';
import { browserInference, browserTranscribe } from './browser-ai';

export const localTranscribe = browserTranscribe;
export async function localRequest(path: string, body: Record<string, unknown>, account?: Account): Promise<any> {
  if (path === '/rank') return browserInference('rank', body);
  if (!account) throw new Error('Connect Google Drive before importing links.');
  const response = await fetch('/api/sources', { method: 'POST', headers: { Authorization: `Bearer ${await accessToken(account)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, action: path.slice(1) }), signal: AbortSignal.timeout(240_000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Source import failed.');
  return data;
}
export async function sourceAudio(ticket: string, account: Account): Promise<File> {
  const parts: Blob[] = [];
  let loaded = 0;
  let total = 1;
  let mime = 'audio/webm';
  while (loaded < total) {
    const response = await fetch('/api/sources', { method: 'POST', headers: { Authorization: `Bearer ${await accessToken(account)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'audio', ticket, offset: loaded }), signal: AbortSignal.timeout(120_000) });
    if (!response.ok) { const data = await response.json(); throw new Error(data.error || 'Audio download failed.'); }
    total = Number(response.headers.get('X-Daybook-Total'));
    if (!total || total > 40_000_000) throw new Error('This audio exceeds the 40 MB browser processing limit. Upload a shorter recording or transcript.');
    const blob = await response.blob();
    if (!blob.size) throw new Error('Audio download ended unexpectedly.');
    mime = response.headers.get('Content-Type') || mime;
    loaded += blob.size; parts.push(blob);
  }
  return new File(parts, mime.includes('mp4') ? 'source.m4a' : 'source.webm', { type: mime });
}
