type Options = { language: string; onFinal(text: string): void; onInterim(text: string): void; onListening(value: boolean): void; onError(message: string): void };
export function startLiveVoice(options: Options, Recognition: new () => any) {
  let active = true;
  let pending = '';
  let restart: ReturnType<typeof setTimeout> | undefined;
  let emptyEnds = 0;
  const delivered = new Set<number>();
  const service = new Recognition();
  service.lang = options.language;
  service.continuous = true;
  service.interimResults = true;
  service.maxAlternatives = 1;
  const flush = () => { if (pending.trim()) options.onFinal(pending.trim()); pending = ''; options.onInterim(''); };
  service.onstart = () => { delivered.clear(); options.onListening(true); };
  service.onresult = (event: any) => {
    let interim = '';
    const final: string[] = [];
    for (let index = event.resultIndex || 0; index < event.results.length; index++) {
      const result = event.results[index];
      if (result.isFinal) { if (!delivered.has(index)) { delivered.add(index); final.push(result[0].transcript); } } else interim += result[0].transcript;
    }
    if (final.length) { emptyEnds = 0; pending = ''; options.onFinal(final.join(' ').trim()); }
    pending = interim.trim(); options.onInterim(pending);
  };
  service.onerror = (event: {error: string}) => {
    if (!active || event.error === 'aborted') return;
    if (event.error === 'no-speech' && emptyEnds < 3) return;
    active = false; options.onListening(false); flush();
    options.onError(event.error === 'not-allowed' ? 'Allow microphone permission in browser site settings.' : event.error === 'network' ? 'The browser live speech service is unavailable. Use Whisper recording instead.' : `Live voice stopped (${event.error}). You can use Whisper recording instead.`);
  };
  service.onend = () => {
    flush();
    if (active && ++emptyEnds <= 3) restart = setTimeout(() => { if (active) { try { service.start(); } catch { active = false; options.onListening(false); options.onError('Live speech could not resume. Start voice typing again or use Whisper recording.'); } } }, 250);
    else { active = false; options.onListening(false); }
  };
  service.start();
  return { stop() { active = false; clearTimeout(restart); service.stop(); options.onListening(false); }, abort() { active = false; clearTimeout(restart); pending = ''; service.onresult = null; service.onend = null; service.onerror = null; service.abort(); options.onInterim(''); options.onListening(false); } };
}
