async (page) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const posted = [];
  await page.route('https://provider.example/**', route => {
    if (route.request().headers()['authorization'] !== 'Bearer sk_custom_saved_test') throw new Error('Custom key missing');
    if (route.request().url().endsWith('/models')) return route.fulfill({ json: { data: [{ id: 'custom-test-model' }] } });
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { choices: [{ message: { content: 'Custom provider response verified.' } }] } });
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('AI provider').selectOption('custom');
  await page.getByLabel('API base URL', { exact: true }).fill('https://provider.example/v1');
  await page.getByLabel('Paste API key', { exact: true }).fill('sk_custom_saved_test');
  await page.getByLabel('Selected model', { exact: true }).fill('custom-test-model');
  if (await page.getByLabel('AI provider').inputValue() !== 'custom') throw new Error('Custom key prefix changed provider');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.locator('.rail-footer').getByText('test@example.com', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  if (await page.getByLabel('Paste API key', { exact: true }).inputValue() !== 'sk_custom_saved_test') throw new Error('Key was not persisted');
  if (await page.getByLabel('AI provider').inputValue() !== 'custom') throw new Error('Custom provider was not persisted');
  await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
  await page.getByLabel('Your prompt').fill('Verify custom provider after reload');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Custom provider response verified.', { exact: true }).waitFor();
  if (posted.length !== 1 || posted[0].model !== 'custom-test-model') throw new Error('Wrong custom provider request');
  const expanded = [];
  await page.route('**/api/sources', route => {
    if (route.request().headers()['authorization'] !== 'Bearer test-token') throw new Error('Source import must use Google access token');
    const request = route.request().postDataJSON();
    if (request.action === 'expand') { expanded.push(request.cursor); return route.fulfill({ json: { urls: [`https://example.com/source-${request.cursor ? 'two' : 'one'}`], nextCursor: request.cursor ? null : 100 } }); }
    return route.fulfill({ json: { title: request.url.includes('two') ? 'Source two' : 'Source one', text: 'A useful imported website source.' } });
  });
  await page.getByRole('button', { name: 'Notebook', exact: true }).click();
  if (await page.getByLabel('Local helper token').count()) throw new Error('Local helper setup still exists');
  await page.getByRole('button', { name: /Learning garden/ }).click();
  await page.getByLabel('Website, YouTube video or playlist links').fill('https://youtube.com/playlist?list=test');
  await page.getByRole('button', { name: 'Import links', exact: true }).click();
  await page.getByRole('checkbox', { name: /Source two/ }).waitFor();
  if (expanded.join(',') !== '0,100') throw new Error('Playlist pagination stopped early');
  await page.getByRole('button', { name: 'Enable on-device tools', exact: true }).waitFor();
  await page.getByLabel('Notebook spoken language').selectOption('te');
  await page.screenshot({ path: 'output/notebook-browser-tools.png', fullPage: true });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Remove all saved keys', exact: true }).click();
  if (await page.getByLabel('Paste API key', { exact: true }).inputValue()) throw new Error('Key removal failed');
  await page.getByRole('button', { name: 'Diary', exact: true }).click();
  await page.route(/https:\/\/www.googleapis.com\/drive\/v3\/files\/mock-[^?]+\?alt=media/, route => route.fulfill({ body: '<p>Sandbox preview test</p><script>parent.localStorage.setItem("preview-canary", "unsafe")</script>', contentType: 'text/html' }));
  await page.evaluate(() => localStorage.setItem('preview-canary', 'safe'));
  await page.locator('input[type=file][multiple]').setInputFiles({ name: 'untrusted.html', mimeType: 'text/html', buffer: Buffer.from('<p>Sandbox preview test</p><script>parent.localStorage.setItem("preview-canary", "unsafe")</script>') });
  await page.getByRole('button', { name: /untrusted.html/ }).first().click();
  await page.frameLocator('iframe[title="untrusted.html"]').getByText('Sandbox preview test', { exact: true }).waitFor();
  if (await page.locator('iframe[title="untrusted.html"]').getAttribute('sandbox') !== '') throw new Error('Preview is not sandboxed');
  if (await page.evaluate(() => localStorage.getItem('preview-canary')) !== 'safe') throw new Error('Preview could access saved credentials');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  console.log('Hosted UI checks passed: custom provider, saved BYOK after cleared session, correct provider requests, token-free browser tools and playlist pagination.');
}
