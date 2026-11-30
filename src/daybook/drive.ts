import { Account, Attachment, Workspace, cacheWorkspace, emptyWorkspace, loadCached } from './model';

type GoogleTokenResponse = { access_token?: string; expires_in?: number; error?: string };

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: { type?: string }) => void;
            hint?: string;
          }): { requestAccessToken(options?: { prompt?: string; hint?: string }): void };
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

export function clientId(): string {
  return localStorage.getItem('daybook:google-client-id')
    || import.meta.env.VITE_GOOGLE_CLIENT_ID
    || '634475536724-0e7apq2ee7p3udvuktuldtip5g54t2ru.apps.googleusercontent.com';
}

export function saveClientId(id: string): void {
  localStorage.setItem('daybook:google-client-id', id.trim());
}

export async function connectGoogle(hint?: string): Promise<Account> {
  const id = clientId();
  if (!id) throw new Error('Add a Google OAuth Web Client ID in Settings first.');
  if (!window.google?.accounts?.oauth2) throw new Error('Google sign-in is still loading. Try again.');
  const response = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Google sign-in timed out. Allow popups and try again in a regular browser.')), 60_000);
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: id,
      scope: SCOPES,
      hint,
      callback: value => { clearTimeout(timer); resolve(value); },
      error_callback: error => { clearTimeout(timer); reject(new Error(`Google sign-in: ${error.type || 'popup failed'}. Allow popups and try again.`)); },
    });
    try {
      client.requestAccessToken({ prompt: 'consent', hint });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
  if (!response.access_token) throw new Error(response.error || 'Google did not grant Drive access.');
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

async function request(account: Account, url: string, options: RequestInit = {}): Promise<Response> {
  if (account.expiresAt <= Date.now()) throw new Error(`Reconnect ${account.email} to access Drive.`);
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${account.token}`);
  const response = await fetch(url, { ...options, headers });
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
  cacheWorkspace(account.id, workspace);
  return { workspace, manifestId };
}

export async function saveWorkspace(account: Account, workspace: Workspace): Promise<string> {
  const found = account.manifestId ? [{ id: account.manifestId }] : await list(account, 'appDataFolder', 'daybook-workspace.json');
  const content = JSON.stringify({ ...workspace, updatedAt: new Date().toISOString() });
  if (found.length) {
    await request(account, `${UPLOAD}/${found[0].id}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: content,
    });
    return found[0].id;
  }
  const { body, contentType } = multipart({
    name: 'daybook-workspace.json',
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  }, new Blob([content], { type: 'application/json' }));
  const response = await request(account, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
  return (await response.json()).id;
}

export async function hashFile(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function uploadFile(account: Account, file: File, hash: string): Promise<Attachment> {
  const { body, contentType } = multipart({
    name: `daybook-file-${hash}`,
    parents: ['appDataFolder'],
    mimeType: file.type || 'application/octet-stream',
  }, file);
  const response = await request(account, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
  return {
    id: crypto.randomUUID(),
    hash,
    name: file.name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    driveId: (await response.json()).id,
    extractedText: file.type.startsWith('text/') ? await file.text() : undefined,
  };
}

export async function downloadFile(account: Account, attachment: Attachment): Promise<Blob> {
  const response = await request(account, `${API}/${attachment.driveId}?alt=media`);
  return response.blob();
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
