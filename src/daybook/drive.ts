import { Account, Attachment, Workspace, cacheWorkspace, emptyWorkspace, loadCached, normalizeWorkspace, mergeWorkspaces } from './model';
import { createSHA256 } from 'hash-wasm';

type GoogleTokenResponse = { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
type GoogleCodeResponse = { code?: string; scope?: string; error?: string; error_description?: string };

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          hasGrantedAllScopes(response: GoogleTokenResponse, ...scopes: string[]): boolean;
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: { type?: string }) => void;
            login_hint?: string;
          }): { requestAccessToken(options?: { prompt?: string; login_hint?: string }): void };
          initCodeClient(config: {
            client_id: string;
            scope: string;
            ux_mode: 'popup';
            login_hint?: string;
            select_account?: boolean;
            callback: (response: GoogleCodeResponse) => void;
            error_callback?: (error: { type?: string }) => void;
          }): { requestCode(): void };
        };
      };
    };
  }
}

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SCOPES = [
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');
const serverTokens = new Map<string, { token: string; expiresAt: number }>();

export async function serverAuthStatus(): Promise<{ configured: boolean; clientId: string }> {
  try {
    const response = await fetch('/api/auth?status=1', { cache: 'no-store' });
    if (!response.ok) return { configured: false, clientId: '' };
    return response.json();
  } catch { return { configured: false, clientId: '' }; }
}

export async function refreshServerAccount(id?: string): Promise<Account | null> {
  const url = id ? `/api/auth?accountId=${encodeURIComponent(id)}` : '/api/auth';
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (response.status === 401) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not renew Google Drive access.');
  const account = data.account as Account;
  serverTokens.set(account.id, { token: account.token, expiresAt: account.expiresAt });
  return account;
}

export async function connectGoogleCode(hint?: string): Promise<Account> {
  if (!window.google?.accounts?.oauth2) throw new Error('Google sign-in is still loading. Try again.');
  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Google sign-in timed out. Allow popups and try again.')), 60_000);
    const client = window.google!.accounts.oauth2.initCodeClient({
      client_id: clientId(),
      scope: SCOPES,
      ux_mode: 'popup',
      login_hint: hint,
      select_account: !hint,
      callback: response => {
        clearTimeout(timer);
        if (response.code) resolve(response.code);
        else reject(new Error(response.error_description || response.error || 'Google did not authorize Drive access.'));
      },
      error_callback: error => { clearTimeout(timer); reject(new Error(`Google sign-in: ${error.type || 'popup failed'}.`)); },
    });
    try { client.requestCode(); }
    catch (error) { clearTimeout(timer); reject(error); }
  });
  const response = await fetch('/api/auth', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XmlHttpRequest' },
    body: JSON.stringify({ code }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Google Drive sign-in failed.');
  const account = data.account as Account;
  serverTokens.set(account.id, { token: account.token, expiresAt: account.expiresAt });
  return account;
}

export function clientId(): string {
  return import.meta.env.VITE_GOOGLE_CLIENT_ID
    || '616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com';
}

export function forgetServerAccount(id: string): void {
  serverTokens.delete(id);
}

export async function connectGoogle(hint?: string): Promise<Account> {
  const id = clientId();
  if (!window.google?.accounts?.oauth2) throw new Error('Google sign-in is still loading. Try again.');
  const response = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Google sign-in timed out. Allow popups and try again in a regular browser.')), 60_000);
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: id,
      scope: SCOPES,
      login_hint: hint,
      callback: value => { clearTimeout(timer); resolve(value); },
      error_callback: error => { clearTimeout(timer); reject(new Error(`Google sign-in: ${error.type || 'popup failed'}. Allow popups and try again.`)); },
    });
    try {
      client.requestAccessToken({ prompt: hint ? '' : 'select_account', login_hint: hint });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
  if (!response.access_token) throw new Error(response.error_description || response.error || 'Google did not grant Drive access.');
  if (!window.google!.accounts.oauth2.hasGrantedAllScopes(response,
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/drive.appdata')) {
    throw new Error('Daybook needs both Google Drive permissions to save your diary and files. Reconnect and approve both permissions.');
  }
  const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${response.access_token}` },
  });
  if (!profileResponse.ok) throw new Error('Could not load your Google account.');
  const profile = await profileResponse.json();
  return {
    id: profile.sub,
    email: profile.email,
    name: profile.name || profile.email,
    picture: profile.picture,
    token: response.access_token,
    expiresAt: Date.now() + (response.expires_in || 3600) * 1000,
  };
}

export async function accessToken(account: Account): Promise<string> {
  if (account.serverManaged) {
    const cached = serverTokens.get(account.id);
    if (cached && cached.expiresAt - Date.now() > 2 * 60_000) return cached.token;
    const refreshed = await refreshServerAccount(account.id);
    if (!refreshed) throw new Error(`Reconnect ${account.email} to access Drive.`);
    return refreshed.token;
  }
  if (account.expiresAt <= Date.now()) throw new Error(`Reconnect ${account.email} to access Drive.`);
  return account.token;
}

async function request(account: Account, url: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${await accessToken(account)}`);
  let response = await fetch(url, { ...options, headers });
  if (response.status === 401 && account.serverManaged) {
    serverTokens.delete(account.id);
    headers.set('Authorization', `Bearer ${await accessToken(account)}`);
    response = await fetch(url, { ...options, headers });
  }
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Google Drive ${response.status}: ${error.slice(0, 240)}`);
  }
  return response;
}

function multipart(metadata: Record<string, unknown>, file: Blob): { body: Blob; contentType: string } {
  const boundary = `daybook_${crypto.randomUUID().replace(/-/g, '')}`;
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
    file,
    `\r\n--${boundary}--`,
  ]);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

async function list(account: Account, space: 'appDataFolder' | 'drive', name: string) {
  const query = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and trashed = false`);
  const response = await request(account, `${API}?spaces=${space}&q=${query}&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000`);
  return (await response.json()).files as { id: string; name: string; mimeType: string }[];
}

export async function ensureFolder(account: Account): Promise<string> {
  if (account.folderId) return account.folderId;
  const found = await list(account, 'drive', 'Daybook');
  const existing = found.find(item => item.mimeType === 'application/vnd.google-apps.folder');
  if (existing) return existing.id;
  const response = await request(account, API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Daybook', mimeType: 'application/vnd.google-apps.folder' }),
  });
  return (await response.json()).id;
}

export async function loadWorkspace(account: Account): Promise<{ workspace: Workspace; manifestId?: string }> {
  const found = await list(account, 'appDataFolder', 'daybook-workspace.json');
  if (!found.length) {
    const cached = loadCached(account.id);
    return { workspace: cached };
  }
  const manifestId = found[0].id;
  const response = await request(account, `${API}/${manifestId}?alt=media`);
  const workspace = await response.json() as Workspace;
  if (workspace.version !== 1 || !Array.isArray(workspace.notes) || !Array.isArray(workspace.chats)) {
    throw new Error('The Drive workspace format is unsupported.');
  }
  return { workspace: normalizeWorkspace(workspace), manifestId };
}

export async function saveWorkspace(account: Account, workspace: Workspace, onMerged?: (merged: Workspace) => void): Promise<string> {
  const found = account.manifestId ? [{ id: account.manifestId }] : await list(account, 'appDataFolder', 'daybook-workspace.json');
  if (found.length) {
    const latest = await request(account, `${API}/${found[0].id}?alt=media`);
    const etag = latest.headers.get('ETag');
    const merged = mergeWorkspaces(normalizeWorkspace(await latest.json()), workspace);
    await request(account, `${UPLOAD}/${found[0].id}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) },
      body: JSON.stringify(merged),
    });
    onMerged?.(merged);
    return found[0].id;
  }
  const { body, contentType } = multipart({
    name: 'daybook-workspace.json',
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  }, new Blob([JSON.stringify(workspace)], { type: 'application/json' }));
  const response = await request(account, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
  return (await response.json()).id;
}

export async function hashFile(file: Blob): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();
  const chunkSize = 8 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    hasher.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()));
  }
  return hasher.digest('hex') as string;
}

async function uploadLargeFile(account: Account, file: File, metadata: Record<string, unknown>, onProgress?: (loaded: number, total: number) => void): Promise<string> {
  const initial = await request(account, `${UPLOAD}?uploadType=resumable&fields=id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': file.type || 'application/octet-stream',
      'X-Upload-Content-Length': String(file.size),
    },
    body: JSON.stringify(metadata),
  });
  const session = initial.headers.get('Location');
  if (!session) throw new Error('Google Drive did not provide a resumable upload session.');
  let offset = 0;
  const chunkSize = 8 * 1024 * 1024;
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    let response: Response;
    try {
      response = await fetch(session, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${await accessToken(account)}`,
          'Content-Type': file.type || 'application/octet-stream',
          'Content-Range': `bytes ${offset}-${end - 1}/${file.size}`,
        },
        body: file.slice(offset, end),
      });
    } catch {
      const status = await fetch(session, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await accessToken(account)}`, 'Content-Range': `bytes */${file.size}` },
      });
      if (status.ok) return (await status.json()).id;
      if (status.status !== 308) throw new Error(`Google Drive upload interrupted (${status.status}).`);
      const range = status.headers.get('Range')?.match(/-(\d+)$/);
      offset = range ? Number(range[1]) + 1 : 0;
      onProgress?.(offset, file.size);
      continue;
    }
    if (response.status === 308) {
      const range = response.headers.get('Range')?.match(/-(\d+)$/);
      offset = range ? Number(range[1]) + 1 : end;
      onProgress?.(offset, file.size);
      continue;
    }
    if (!response.ok) throw new Error(`Google Drive upload failed (${response.status}): ${(await response.text()).slice(0, 180)}`);
    onProgress?.(file.size, file.size);
    return (await response.json()).id;
  }
  throw new Error('Google Drive upload ended before the file was confirmed.');
}

export async function uploadFile(account: Account, file: File, hash: string, onProgress?: (loaded: number, total: number) => void, parentId?: string): Promise<Attachment> {
  const metadata = {
    name: parentId ? file.name : `daybook-file-${hash}`,
    parents: [parentId || 'appDataFolder'],
    mimeType: file.type || 'application/octet-stream',
  };
  let driveId: string;
  if (file.size > 5_000_000) {
    driveId = await uploadLargeFile(account, file, metadata, onProgress);
  } else {
    const { body, contentType } = multipart(metadata, file);
    const response = await request(account, `${UPLOAD}?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    });
    driveId = (await response.json()).id;
    onProgress?.(file.size, file.size);
  }
  return {
    id: crypto.randomUUID(),
    hash,
    name: file.name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    driveId,
    extractedText: file.type.startsWith('text/') ? await file.text() : undefined,
  };
}

export async function downloadFile(account: Account, attachment: Attachment, onProgress?: (loaded: number, total: number) => void): Promise<Blob> {
  const response = await request(account, `${API}/${attachment.driveId}?alt=media`);
  if (!onProgress || !response.body) return response.blob();
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const total = Number(response.headers.get('Content-Length')) || attachment.size;
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value.slice() as Uint8Array<ArrayBuffer>);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  return new Blob(chunks, { type: attachment.mime });
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function makeNewWorkspace(): Workspace {
  return emptyWorkspace();
}

export async function ensureNotebookFolder(account: Account, title: string): Promise<string> {
  const found = await list(account, 'drive', 'CUSTOM NOTEBOOKS');
  let root = found.find(item => item.mimeType === 'application/vnd.google-apps.folder')?.id;
  if (!root) {
    const response = await request(account, API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'CUSTOM NOTEBOOKS', mimeType: 'application/vnd.google-apps.folder' }) });
    root = (await response.json()).id;
  }
  const response = await request(account, API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: title, parents: [root], mimeType: 'application/vnd.google-apps.folder' }) });
  return (await response.json()).id;
}

export async function trashDriveItem(account: Account, id: string): Promise<void> {
  await request(account, `${API}/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}

export async function deletePrivateFile(account: Account, id: string): Promise<void> {
  // Google forbids trashing appDataFolder files; delete only after the encrypted copy is durable.
  await request(account, `${API}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
