export type Provider = 'openai' | 'gemini' | 'groq' | 'custom';
export type ProviderSettings = { provider: Provider; key: string; model: string; baseUrl?: string };
const defaults: Record<Provider, string> = { gemini: 'gemini-2.5-flash', openai: 'gpt-4o-mini', groq: 'llama-3.3-70b-versatile', custom: '' };
const storageKey = (id: string) => `daybook:providers:${id}`;
const fresh = (provider: Provider = 'gemini'): ProviderSettings => ({ provider, key: '', model: defaults[provider] });
function stored(id: string): { active?: ProviderSettings; profiles?: Partial<Record<Provider, ProviderSettings>> } {
  try { const data = JSON.parse(localStorage.getItem(storageKey(id)) || '{}'); return data && typeof data === 'object' ? data : {}; } catch { return {}; }
}
const valid = (value: ProviderSettings | undefined): value is ProviderSettings => !!value && Object.hasOwn(defaults, value.provider) && typeof value.key === 'string' && typeof value.model === 'string' && (value.baseUrl === undefined || typeof value.baseUrl === 'string');
export function loadProvider(accountId = 'device'): ProviderSettings {
  const saved = stored(accountId).active;
  if (valid(saved)) return saved;
  if (accountId !== 'device') {
    const beforeLogin = stored('device').active;
    if (valid(beforeLogin)) { saveProvider(beforeLogin, accountId); localStorage.removeItem(storageKey('device')); return beforeLogin; }
  }
  try {
    const legacy = JSON.parse(sessionStorage.getItem('daybook:provider') || 'null');
    if (valid(legacy)) { if (accountId !== 'device') { saveProvider(legacy, accountId); sessionStorage.removeItem('daybook:provider'); } return legacy; }
  } catch { /* Ignore malformed or unavailable old browser storage. */ }
  return fresh();
}
export function loadProviderProfile(provider: Provider, accountId = 'device'): ProviderSettings {
  const saved = stored(accountId).profiles?.[provider];
  return valid(saved) ? saved : fresh(provider);
}
export function saveProvider(settings: ProviderSettings, accountId = 'device'): void {
  const data = stored(accountId);
  localStorage.setItem(storageKey(accountId), JSON.stringify({ active: settings, profiles: { ...data.profiles, [settings.provider]: settings } }));
}
export function clearProviders(accountId = 'device'): void {
  localStorage.removeItem(storageKey(accountId)); sessionStorage.removeItem('daybook:provider');
}
export function providerEndpoint(settings: ProviderSettings, path: string): string {
  const base = settings.provider === 'custom' ? settings.baseUrl?.trim() : settings.provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1';
  if (!base) throw new Error('Enter the custom provider’s OpenAI-compatible API base URL first.');
  const url = new URL(base);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTPS API base URL without credentials, query or fragment. HTTP is supported only for localhost.');
  return `${url.href.replace(/\/$/, '')}/${path}`;
}
