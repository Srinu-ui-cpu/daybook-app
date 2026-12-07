import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { File } from 'node:buffer';
import { mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

const cache = new Map();
globalThis.localStorage = {
  getItem: key => cache.get(key) ?? null,
  setItem: (key, value) => cache.set(key, value),
  removeItem: key => cache.delete(key),
};
await mkdir('node_modules/.tmp', { recursive: true });
await build({
  entryPoints: ['src/daybook/drive.ts'],
  outfile: 'node_modules/.tmp/daybook-drive-test.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  define: { 'import.meta.env': '{}' },
});
const { hashFile, uploadFile, downloadFile, saveWorkspace, loadWorkspace } = await import('../node_modules/.tmp/daybook-drive-test.mjs');
const account = { id: 'test', email: 'test@example.com', token: 'test-token', expiresAt: Date.now() + 60_000 };

const small = new File(['same bytes'], 'hello.txt', { type: 'text/plain' });
assert.equal(await hashFile(small), createHash('sha256').update('same bytes').digest('hex'));
globalThis.fetch = async (url, options) => {
  assert.match(String(url), /uploadType=multipart/);
  assert.match(options.headers.get('Content-Type'), /multipart\/related/);
  const body = await options.body.text();
  assert.match(body, /"parents":\["appDataFolder"\]/);
  assert.match(body, /same bytes/);
  return Response.json({ id: 'small-file-id' });
};
assert.equal((await uploadFile(account, small, await hashFile(small))).driveId, 'small-file-id');

const large = new File([new Uint8Array(10_000_000)], 'large.bin', { type: 'application/octet-stream' });
let chunks = 0;
globalThis.fetch = async (url, options) => {
  if (String(url).includes('uploadType=resumable')) {
    assert.equal(options.method, 'POST');
    assert.match(options.body, /"appDataFolder"/);
    return new Response(null, { status: 200, headers: { Location: 'https://example.test/session' } });
  }
  assert.equal(String(url), 'https://example.test/session');
  assert.equal(options.method, 'PUT');
  chunks++;
  if (chunks === 1) {
    assert.equal(options.headers['Content-Range'], 'bytes 0-8388607/10000000');
    return new Response(null, { status: 308, headers: { Range: 'bytes=0-8388607' } });
  }
  assert.equal(options.headers['Content-Range'], 'bytes 8388608-9999999/10000000');
  return Response.json({ id: 'large-file-id' });
};
const uploadProgress = [];
assert.equal((await uploadFile(account, large, 'hash', (loaded, total) => uploadProgress.push([loaded, total]))).driveId, 'large-file-id');
assert.equal(chunks, 2);
assert.deepEqual(uploadProgress, [[8388608, 10000000], [10000000, 10000000]]);

globalThis.fetch = async () => new Response('downloaded', { headers: { 'Content-Length': '10' } });
const downloadProgress = [];
const downloaded = await downloadFile(account, { id: 'file', driveId: 'stored', size: 10, mime: 'text/plain' }, (loaded, total) => downloadProgress.push([loaded, total]));
assert.equal(await downloaded.text(), 'downloaded');
assert.deepEqual(downloadProgress, [[10, 10]]);

const workspace = { version: 1, notes: [], chats: [], updatedAt: '2026-11-30T00:00:00.000Z' };
globalThis.fetch = async (url, options) => {
  if (String(url).includes('spaces=appDataFolder')) return Response.json({ files: [] });
  assert.match(String(url), /uploadType=multipart/);
  assert.match(await options.body.text(), /daybook-workspace.json/);
  return Response.json({ id: 'manifest-id' });
};
assert.equal(await saveWorkspace(account, workspace), 'manifest-id');
globalThis.fetch = async url => String(url).includes('spaces=appDataFolder')
  ? Response.json({ files: [{ id: 'manifest-id', name: 'daybook-workspace.json' }] })
  : Response.json(workspace);
assert.equal((await loadWorkspace(account)).manifestId, 'manifest-id');
const lockedWorkspace = { ...workspace, notes: [], chats: [], tasks: [], deletedTaskIds: [], deletedNoteIds: ['private-note'], locker: { salt: 'salt', iv: 'nonce', ciphertext: 'cipher', updatedAt: '2026-12-07' } };
let patched;
globalThis.fetch = async (url, options) => {
  if (String(url).includes('alt=media')) return Response.json(lockedWorkspace, { headers: { ETag: 'revision-1' } });
  assert.equal(options.headers.get('If-Match'), 'revision-1');
  patched = JSON.parse(options.body);
  return Response.json({});
};
await saveWorkspace({ ...account, manifestId: 'manifest-id' }, { ...workspace, notes: [{ id: 'private-note', attachments: [], updatedAt: '2026-12-07' }] });
assert.equal(patched.notes.length, 0, 'stale active client must not overwrite locked notes');
assert.equal(patched.locker.ciphertext, 'cipher');
console.log('Drive upload, hashing, and workspace contract checks passed');
