let worker: Worker | null = null;
let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;
export function inferenceStatus(status: string) { window.dispatchEvent(new CustomEvent('daybook-inference', { detail: status })); }
export function browserInference(task: 'speech' | 'rank', input: Record<string, unknown> = {}): Promise<any> {
  const result = queue.catch(() => undefined).then(() => new Promise((resolve, reject) => {
    if (!window.Worker || !window.WebAssembly) { reject(new Error('On-device AI needs a browser with Web Workers and WebAssembly. Use current Chrome, Edge, Firefox or Safari.')); return; }
    worker ||= new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' });
    const service = worker;
    const id = ++nextId;
    const cleanup = () => { clearTimeout(timer); service.removeEventListener('message', receive); service.removeEventListener('error', failed); };
    const failed = () => { cleanup(); service.terminate(); worker = null; inferenceStatus('On-device processing failed.'); reject(new Error('The on-device model could not run. Check available memory, model downloads and browser support.')); };
    const receive = (event: MessageEvent) => {
      if (event.data.status) inferenceStatus(event.data.status);
      if (event.data.id !== id) return;
      cleanup(); inferenceStatus(event.data.error ? 'On-device processing failed.' : 'On-device processing is ready.');
      if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.result);
    };
    const timer = setTimeout(failed, 15 * 60_000);
    service.addEventListener('message', receive); service.addEventListener('error', failed);
    const audio = input.audio as Float32Array | undefined;
    service.postMessage({ ...input, task, id }, audio ? [audio.buffer] : []);
  }));
  queue = result;
  return result;
}
export async function browserTranscribe(file: File, translate = false, language = 'en'): Promise<string> {
  if (file.size > 40_000_000) throw new Error('For on-device transcription, split files larger than 40 MB into smaller recordings.');
  // Check duration before decoding compressed media into a potentially large PCM buffer.
  const url = URL.createObjectURL(file);
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const audio = document.createElement('audio');
      const done = (value: number) => { clearTimeout(timer); audio.onloadedmetadata = null; audio.onerror = null; audio.removeAttribute('src'); audio.load(); resolve(value); };
      const timer = setTimeout(() => { audio.removeAttribute('src'); audio.load(); reject(new Error('Could not read audio duration. Export to WAV/MP3 or use a shorter recording.')); }, 15_000);
      audio.onloadedmetadata = () => done(audio.duration);
      audio.onerror = () => done(NaN);
      audio.preload = 'metadata'; audio.src = url;
    });
    if (Number.isFinite(duration) && duration > 30 * 60) throw new Error('Split recordings longer than 30 minutes for on-device transcription.');
    if (!Number.isFinite(duration) && file.size > 2_000_000) throw new Error('This recording has no readable duration. Export to WAV/MP3 or use a smaller recording.');
  } finally { URL.revokeObjectURL(url); }
  inferenceStatus('Decoding audio on your device…');
  const context = new AudioContext({ sampleRate: 16000 });
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (decoded.duration > 30 * 60) throw new Error('Split recordings longer than 30 minutes to keep browser memory bounded.');
    const samples = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const data = decoded.getChannelData(channel);
      for (let index = 0; index < data.length; index++) samples[index] += data[index] / decoded.numberOfChannels;
    }
    return (await browserInference('speech', { audio: samples, translate, language: language.split('-')[0] })).text;
  } catch (error) { inferenceStatus('Audio processing stopped.'); throw error; }
  finally { await context.close(); }
}
