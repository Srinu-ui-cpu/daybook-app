export async function requestAI(url: string, options: RequestInit, send: typeof fetch = fetch, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))): Promise<any> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await send(url, { ...options, signal: AbortSignal.timeout(90_000) });
    const result = await response.json().catch(() => ({}));
    if (response.ok) return result;
    const retryable = [429, 500, 502, 503, 504].includes(response.status);
    const retry = response.headers.get('Retry-After');
    const delay = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 1000 * 2 ** attempt + Math.random() * 300;
    if (retryable && attempt < 2 && delay <= 15_000) { await sleep(Math.max(0, delay)); continue; }
    throw new Error(retryable ? `Your AI provider is busy or rate-limited. Your prompt is saved. Retry later or choose another model in Settings. ${result.error?.message || ''}` : result.error?.message || `AI request failed (${response.status}).`);
  }
}
