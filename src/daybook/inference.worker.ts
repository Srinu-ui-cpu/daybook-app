import { env, pipeline } from '@huggingface/transformers';
env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;
let model: any = null;
let modelTask = '';
async function load(task: 'speech' | 'rank') {
  if (model && modelTask === task) return model;
  if (model) { await model.dispose(); model = null; }
  modelTask = task;
  const progress_callback = (progress: any) => postMessage({ status: progress.status === 'progress' ? `Downloading ${task === 'speech' ? 'speech' : 'search'} model: ${Math.round(progress.progress || 0)}%` : `Preparing ${task === 'speech' ? 'speech' : 'search'} model…` });
  model = await (pipeline as any)(task === 'speech' ? 'automatic-speech-recognition' : 'feature-extraction', task === 'speech' ? 'onnx-community/whisper-tiny' : 'Xenova/all-MiniLM-L6-v2', { device: 'wasm', dtype: 'q8', progress_callback });
  return model;
}
onmessage = async event => {
  const { id, task, audio, question, passages, translate, language, warmup } = event.data;
  try {
    const service = await load(task);
    postMessage({ status: warmup ? 'On-device processing is ready.' : task === 'speech' ? 'Transcribing on your device…' : 'Ranking passages on your device…' });
    let result: unknown;
    if (warmup) result = { ready: true };
    else if (task === 'speech') {
      const output = await service(audio, { chunk_length_s: 30, stride_length_s: 5, language: language || 'en', task: translate ? 'translate' : 'transcribe' });
      result = { text: output.text };
    } else {
      const embed = async (text: string) => (await service(text, { pooling: 'mean', normalize: true })).data as Float32Array;
      const query = await embed(question);
      const scored = [];
      for (const passage of passages) {
        const vector = await embed(passage.content);
        scored.push({ id: passage.id, score: query.reduce((sum: number, value: number, index: number) => sum + value * vector[index], 0) });
      }
      result = { ids: scored.sort((a, b) => b.score - a.score).map(item => item.id) };
    }
    postMessage({ id, result });
  } catch (error) { postMessage({ id, error: error instanceof Error ? error.message : 'On-device processing failed.' }); }
};
