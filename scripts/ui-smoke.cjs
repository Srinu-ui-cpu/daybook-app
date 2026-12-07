async (page) => {
  const day = new Date().toLocaleDateString('en-CA');
  let manifest = { version: 1, notes: [
    { id: 'one', title: 'Morning reflection', date: day, body: 'Walked in the park.', attachments: [], updatedAt: new Date().toISOString() },
    { id: 'two', title: 'Evening reflection', date: day, body: 'PRIVATE_CANARY_73921', attachments: [], updatedAt: new Date().toISOString() },
  ], chats: [], tasks: [], deletedTaskIds: [], updatedAt: new Date().toISOString() };
  const requests = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/auth**', route => route.fulfill({ json: route.request().url().includes('status=1') ? { configured: true, clientId: '616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com' } : { account: { id: 'test-ui', email: 'test@example.com', name: 'Test User', token: 'test-token', expiresAt: Date.now() + 3600000, serverManaged: true } } }));
  await page.route('https://www.googleapis.com/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.searchParams.get('alt') === 'media') return route.fulfill({ json: manifest, headers: { ETag: 'test-etag' } });
    if (request.method() === 'PATCH' && url.pathname.includes('manifest')) { manifest = request.postDataJSON(); return route.fulfill({ json: {} }); }
    if (request.method() === 'POST') return route.fulfill({ json: { id: `mock-${Date.now()}` } });
    if (request.method() === 'PATCH' || request.method() === 'DELETE') return route.fulfill({ json: {} });
    return route.fulfill({ json: { files: url.searchParams.get('spaces') === 'appDataFolder' ? [{ id: 'manifest', name: 'daybook-workspace.json' }] : [{ id: 'root-folder', name: 'Daybook', mimeType: 'application/vnd.google-apps.folder' }] } });
  });
  await page.route('https://api.groq.com/**', async route => { requests.push(route.request().postData()); return route.fulfill({ json: { choices: [{ message: { content: 'Take a small walk. Evidence: Morning reflection [1].' } }] } }); });
  await page.addInitScript(() => sessionStorage.setItem('daybook:provider', JSON.stringify({ provider: 'groq', key: 'gsk_test', model: 'llama-3.3-70b-versatile' })));
  await page.reload();
  await page.locator('.rail-footer').getByText('test@example.com', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Diary', exact: true }).click();
  await page.getByRole('button', { name: /Morning reflection/ }).first().waitFor();
  if (await page.locator('.day-note-grid .note-tile').count() !== 2) throw new Error('Daily note grid missing entries');
  await page.getByRole('button', { name: /Evening reflection/ }).first().click();
  await page.getByRole('button', { name: 'Move to locker', exact: true }).click();
  await page.getByLabel('Locker PIN').fill('58291374');
  await page.getByRole('button', { name: 'Create locker', exact: true }).click();
  await page.getByRole('button', { name: 'Encrypt and move', exact: true }).click();
  await page.getByRole('button', { name: /Evening reflection/ }).waitFor();
  if (JSON.stringify(manifest).includes('PRIVATE_CANARY_73921')) throw new Error('Plaintext leaked into manifest');
  await page.getByRole('button', { name: 'Lock now', exact: true }).click();
  await page.getByLabel('Locker PIN').fill('11111111');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Incorrect PIN' }).waitFor();
  await page.getByLabel('Locker PIN').fill('58291374');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: /Evening reflection/ }).waitFor();
  await page.screenshot({ path: 'output/locker.png', fullPage: true });
  await page.getByRole('button', { name: 'Suggestions', exact: true }).click();
  await page.getByRole('button', { name: 'Get honest suggestions', exact: true }).click();
  await page.locator('.insight-response').waitFor();
  await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
  await page.getByLabel('Your prompt').fill('What did I do today?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Edit prompt', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Edit prompt', exact: true }).click();
  await page.getByRole('textbox', { name: /Edit and resend/ }).fill('What should I try tomorrow?');
  await page.getByRole('button', { name: 'Save and resend', exact: true }).click();
  await page.getByRole('button', { name: 'Edit prompt', exact: true }).waitFor();
  if (requests.some(body => body.includes('PRIVATE_CANARY_73921'))) throw new Error('Locker leaked into AI request');
  await page.getByRole('button', { name: 'Notebook', exact: true }).click();
  await page.getByLabel('New notebook').fill('Learning garden');
  await page.getByRole('button', { name: /Create notebook/ }).click();
  await page.getByRole('heading', { name: 'Learning garden', exact: true }).waitFor();
  await page.getByLabel('Upload notebook files').setInputFiles({ name: 'garden.txt', mimeType: 'text/plain', buffer: Buffer.from('Plants need light, water and healthy soil.') });
  await page.getByRole('checkbox', { name: /garden.txt/ }).waitFor();
  await page.getByLabel('Ask your sources').fill('What do plants need?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.locator('.insight-response').waitFor();
  await page.screenshot({ path: 'output/notebook-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'output/notebook-mobile.png', fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflow) throw new Error('Mobile layout overflows viewport');
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('UI smoke passed: daily grid, encrypted move, wrong/right PIN, AI privacy, suggestions, prompt editing, notebook upload and mobile layout.');
}
