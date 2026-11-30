import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import handler from '../api/auth.js';

const origin = 'https://daybook-app-s-bb1a.vercel.app';
const clientId = '616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com';
const scopes = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata';
const originalFetch = globalThis.fetch;
const originalSecret = process.env.GOOGLE_CLIENT_SECRET;
const originalKey = process.env.DAYBOOK_SESSION_KEY;

function response() {
  return {
    headers: {},
    statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

try {
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.DAYBOOK_SESSION_KEY;
  let res = response();
  await handler({ method: 'GET', query: { status: '1' }, headers: {} }, res);
  assert.equal(res.body.configured, false);

  process.env.GOOGLE_CLIENT_SECRET = 'server-only-secret';
  process.env.DAYBOOK_SESSION_KEY = randomBytes(32).toString('base64url');
  res = response();
  await handler({ method: 'GET', query: { status: '1' }, headers: {} }, res);
  assert.deepEqual(res.body, { configured: true, clientId });

  res = response();
  await handler({ method: 'POST', headers: { origin: 'https://attacker.example', 'x-requested-with': 'XmlHttpRequest' }, body: { code: 'test' } }, res);
  assert.equal(res.statusCode, 403);

  let exchanges = 0;
  globalThis.fetch = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('client_secret'), 'server-only-secret');
      if (body.get('grant_type') === 'authorization_code') {
        exchanges += 1;
        assert.equal(body.get('redirect_uri'), origin);
        return new Response(JSON.stringify({ access_token: 'initial-token', refresh_token: 'private-refresh-token', scope: scopes, expires_in: 3600 }), { status: 200 });
      }
      assert.equal(body.get('refresh_token'), 'private-refresh-token');
      return new Response(JSON.stringify({ access_token: 'renewed-token', scope: scopes, expires_in: 3600 }), { status: 200 });
    }
    if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
      return new Response(JSON.stringify({ sub: '1234567890', email: 'test@example.com', name: 'Test' }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  res = response();
  await handler({ method: 'POST', headers: { origin, 'x-requested-with': 'XmlHttpRequest' }, body: { code: 'one-time-code' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(exchanges, 1);
  assert.equal(res.body.account.token, 'initial-token');
  assert.ok(res.headers['Set-Cookie'][0].includes('HttpOnly; Secure; SameSite=Strict'));
  assert.ok(!JSON.stringify(res.body).includes('private-refresh-token'));
  const cookieHeader = res.headers['Set-Cookie'].map(item => item.split(';')[0]).join('; ');

  res = response();
  await handler({ method: 'GET', query: { accountId: '1234567890' }, headers: { cookie: cookieHeader } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.account.token, 'renewed-token');
  assert.ok(!JSON.stringify(res.body).includes('private-refresh-token'));

  res = response();
  await handler({ method: 'DELETE', query: { accountId: '1234567890' }, headers: { origin, 'x-requested-with': 'XmlHttpRequest', cookie: cookieHeader } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.removed, true);
  assert.ok(res.headers['Set-Cookie'].some(item => item.includes('daybook_refresh_1234567890=;') && item.includes('Max-Age=0')));
  console.log('OAuth exchange, encrypted session, refresh, account removal, and origin checks passed');
} finally {
  globalThis.fetch = originalFetch;
  if (originalSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
  else process.env.GOOGLE_CLIENT_SECRET = originalSecret;
  if (originalKey === undefined) delete process.env.DAYBOOK_SESSION_KEY;
  else process.env.DAYBOOK_SESSION_KEY = originalKey;
}
