export function localSettings() {
  return { token: sessionStorage.getItem('daybook:local-token') || '', url: 'http://127.0.0.1:8765' };
}
export async function localRequest(path: string, body: unknown) {
  const settings = localSettings();
  if (!settings.token) throw new Error('Start the local helper and paste its connection token in Notebook. It is required for private local transcription and link imports.');
  let response: Response;
  try { response = await fetch(`${settings.url}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${settings.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30 * 60_000) }); }
  catch { throw new Error('Cannot reach the local helper. Start it on this computer and allow browser local-network access.'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Local processing failed.');
  return data;
}
export async function localTranscribe(file: File, translate = false): Promise<string> {
  if (file.size > 80_000_000) throw new Error('For recordings over 80 MB, import a public link or split the audio to keep memory use low.');
  const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
  return (await localRequest('/transcribe', { audio: base64, name: file.name, translate })).text;
}
