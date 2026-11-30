import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const CLIENT_ID = '616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com';
const ORIGIN = 'https://daybook-app-s-bb1a.vercel.app';
const COOKIE_AGE = 90 * 24 * 60 * 60;
const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
];

function config() {
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  const key = process.env.DAYBOOK_SESSION_KEY ? Buffer.from(process.env.DAYBOOK_SESSION_KEY, 'base64url') : null;
  return secret && key?.length === 32 ? { secret, key } : null;
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(part => {
    const index = part.indexOf('=');
    return index < 0 ? ['', ''] : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }).filter(([name]) => name));
}

function accountCookie(id) {
  if (!/^[A-Za-z0-9_-]{5,128}$/.test(id || '')) throw new Error('Invalid account ID.');
  return `daybook_refresh_${id}`;
}

function seal(value, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function unseal(value, key) {
  const bytes = Buffer.from(value || '', 'base64url');
  if (bytes.length < 29) throw new Error('Invalid session.');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}

function setSessionCookie(res, id, refreshToken, key) {
  res.setHeader('Set-Cookie', [
    `${accountCookie(id)}=${seal({ id, refreshToken }, key)}; Path=/api/auth; Max-Age=${COOKIE_AGE}; HttpOnly; Secure; SameSite=Strict`,
    `daybook_last=${id}; Path=/api/auth; Max-Age=${COOKIE_AGE}; HttpOnly; Secure; SameSite=Strict`,
  ]);
}

async function tokenRequest(parameters) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(parameters),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error('Google could not issue a session token.');
  return data;
}

async function profile(token) {
  const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Google could not confirm the account.');
  const data = await response.json();
  if (!data.sub || !data.email) throw new Error('Google did not return the required account details.');
  return data;
}

function accountResponse(user, token) {
  return {
    id: user.sub,
    email: user.email,
    name: user.name || user.email,
    picture: user.picture,
    token: token.access_token,
    expiresAt: Date.now() + (token.expires_in || 3600) * 1000,
    serverManaged: true,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const settings = config();
  if (req.method === 'GET' && req.query?.status === '1') {
    return res.status(200).json({ configured: Boolean(settings), clientId: CLIENT_ID });
  }
  if (!settings) return res.status(503).json({ error: 'Server refresh is not configured.' });

  try {
    if (req.method === 'DELETE') {
      if (req.headers.origin !== ORIGIN || req.headers['x-requested-with'] !== 'XmlHttpRequest') {
        return res.status(403).json({ error: 'Invalid request origin.' });
      }
      const id = req.query?.accountId;
      if (typeof id !== 'string') return res.status(400).json({ error: 'Missing account ID.' });
      const name = accountCookie(id);
      const saved = cookies(req);
      const cleared = [`${name}=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=Strict`];
      if (saved.daybook_last === id) cleared.push('daybook_last=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
      res.setHeader('Set-Cookie', cleared);
      return res.status(200).json({ removed: true });
    }

    if (req.method === 'POST') {
      if (req.headers.origin !== ORIGIN || req.headers['x-requested-with'] !== 'XmlHttpRequest') {
        return res.status(403).json({ error: 'Invalid request origin.' });
      }
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (typeof body?.code !== 'string' || !body.code || body.code.length > 2048) {
        return res.status(400).json({ error: 'Missing Google authorization code.' });
      }
      const token = await tokenRequest({
        code: body.code,
        client_id: CLIENT_ID,
        client_secret: settings.secret,
        redirect_uri: ORIGIN,
        grant_type: 'authorization_code',
      });
      const granted = new Set((token.scope || '').split(' '));
      if (!DRIVE_SCOPES.every(scope => granted.has(scope))) {
        return res.status(403).json({ error: 'Both Google Drive permissions are required.' });
      }
      const user = await profile(token.access_token);
      const existing = cookies(req)[accountCookie(user.sub)];
      let priorRefreshToken;
      try { priorRefreshToken = unseal(existing, settings.key).refreshToken; } catch { /* First connection. */ }
      const refreshToken = token.refresh_token || priorRefreshToken;
      if (!refreshToken) return res.status(409).json({ error: 'Google did not issue a refresh token. Remove Daybook from Google Account permissions, then reconnect once.' });
      setSessionCookie(res, user.sub, refreshToken, settings.key);
      return res.status(200).json({ account: accountResponse(user, token) });
    }

    if (req.method === 'GET') {
      const saved = cookies(req);
      const id = req.query?.accountId || saved.daybook_last;
      if (typeof id !== 'string') return res.status(401).json({ error: 'No saved Google session.' });
      const sealed = saved[accountCookie(id)];
      if (!sealed) return res.status(401).json({ error: 'No saved Google session for this account.' });
      const session = unseal(sealed, settings.key);
      if (session.id !== id || typeof session.refreshToken !== 'string') throw new Error('Invalid session.');
      const token = await tokenRequest({
        refresh_token: session.refreshToken,
        client_id: CLIENT_ID,
        client_secret: settings.secret,
        grant_type: 'refresh_token',
      });
      const user = await profile(token.access_token);
      if (user.sub !== id) throw new Error('Google account changed.');
      setSessionCookie(res, id, token.refresh_token || session.refreshToken, settings.key);
      return res.status(200).json({ account: accountResponse(user, token) });
    }

    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (error) {
    console.error('Daybook authentication failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(401).json({ error: 'Google session needs a new sign-in.' });
  }
}
