import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { emptyWorkspace } from '../src/daybook/model.ts';
import { createLocker, sealLocker, unlockLocker } from '../src/daybook/locker.ts';

await build({ entryPoints: ['src/daybook/backup.ts'], outfile: 'node_modules/.tmp/backup-test.mjs', bundle: true, platform: 'node', format: 'esm', packages: 'external', define: { 'import.meta.env': '{}' } });
const { exportBackup, restoreBackup } = await import('../node_modules/.tmp/backup-test.mjs');
const hash = text => createHash('sha256').update(text).digest('hex');
const encrypted = { id: 'cipher', hash: hash('encrypted-file-bytes'), name: 'encrypted-locker-file', mime: 'application/octet-stream', size: 20, driveId: 'old-cipher' };
const sourceFile = { id: 'source', hash: hash('source text'), name: 'source.txt', mime: 'text/plain', size: 11, driveId: 'old-source' };
const created = await createLocker('58291374');
const secret = { id: 'private', locked: true, title: 'Secret', body: 'hidden', attachments: [{ ...encrypted, name: 'private.txt' }], updatedAt: new Date().toISOString() };
const locker = await sealLocker(created.key, [secret], created.envelope);
const workspace = { ...emptyWorkspace(), results:[{id:'r',kind:'insight',title:'Saved week',content:'## Progress',theme:'sage',createdAt:'2026-12-07',updatedAt:'2026-12-07'}], locker, lockerFiles: [encrypted], notebooks: [{ id: 'book', title: 'Research', folderId: 'old-folder', sources: [{ id: 's', title: 'Source', text: 'source text', attachment: sourceFile, updatedAt: new Date().toISOString() }], updatedAt: new Date().toISOString() }] };
let download;
globalThis.document = { createElement: () => ({ click() { download = fetch(this.href).then(response => response.blob()); }, remove() {} }), body: { append() {} } };
const rawFetch = globalThis.fetch;
const timeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms) => { const timer = timeout(callback, ms); timer.unref(); return timer; };
let uploads = 0;
const parents = [];
globalThis.fetch = async (url, options = {}) => {
  if (String(url).startsWith('blob:')) return rawFetch(url);
  if (String(url).includes('alt=media')) return new Response(String(url).includes('old-cipher') ? 'encrypted-file-bytes' : 'source text');
  if (String(url).includes('spaces=drive')) return Response.json({ files: [{ id: 'notebook-root', mimeType: 'application/vnd.google-apps.folder' }] });
  if (String(url).includes('uploadType=multipart')) {
    uploads++;
    const body = await options.body.text();
    parents.push(body.match(/"parents":\["([^"]+)"\]/)?.[1]);
    return Response.json({ id: `restored-file-${uploads}` });
  }
  if (options.method === 'POST') return Response.json({ id: 'restored-notebook-folder' });
  throw new Error(`Unexpected request ${url}`);
};
const account = { id: 'test', token: 'test-token', expiresAt: Date.now() + 3600000 };
await exportBackup(account, workspace, 'a long test backup passphrase');
const backup = new File([await download], 'test.daybook');
const restored = await restoreBackup(account, backup, 'a long test backup passphrase', emptyWorkspace());
assert.equal(restored.locker.ciphertext, locker.ciphertext);
assert.equal(restored.results[0].title,'Saved week');
assert.equal((await unlockLocker('58291374', restored.locker)).notes[0].body, 'hidden');
assert.equal(restored.lockerFiles[0].driveId, 'restored-file-1');
assert.equal(restored.notebooks[0].folderId, 'restored-notebook-folder');
assert.equal(restored.notebooks[0].sources[0].attachment.driveId, 'restored-file-2');
assert.deepEqual(parents, ['appDataFolder', 'restored-notebook-folder']);
await assert.rejects(restoreBackup(account, backup, 'incorrect but long password', emptyWorkspace()), /Wrong passphrase/);
console.log('Backup round-trip passed: locker ciphertext, original PIN, encrypted attachment registry, notebook folders, source files and wrong passphrase.');
