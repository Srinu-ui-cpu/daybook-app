"""Loopback-only, token-protected ingestion. Never receives Daybook's Google or AI keys."""
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import urllib3
import certifi
from bs4 import BeautifulSoup
from faster_whisper import WhisperModel
import yt_dlp
import av
import numpy as np

TOKEN = secrets.token_urlsafe(32)
ORIGINS = {'https://daybook-app-s-bb1a.vercel.app', 'http://localhost:5173', 'http://127.0.0.1:5173'}
MODEL = None
INFERENCE = threading.Lock()
RANKER = None
RANK_LOCK = threading.Lock()

def rank_passages(question, passages):
    global RANKER
    if len(passages) > 32 or any(len(item['content']) > 5000 for item in passages):
        raise ValueError('Local ranking accepts at most 32 bounded passages per request.')
    with RANK_LOCK:
        if RANKER is None:
            from huggingface_hub import hf_hub_download
            from tokenizers import Tokenizer
            import onnxruntime as ort
            checkpoint = 'Xenova/all-MiniLM-L6-v2'
            tokenizer = Tokenizer.from_file(hf_hub_download(checkpoint, 'tokenizer.json'))
            tokenizer.enable_truncation(max_length=256)
            options = ort.SessionOptions()
            options.intra_op_num_threads = min(4, os.cpu_count() or 2)
            session = ort.InferenceSession(hf_hub_download(checkpoint, 'onnx/model_quantized.onnx'), sess_options=options, providers=['CPUExecutionProvider'])
            RANKER = tokenizer, session
        tokenizer, session = RANKER
        def embed(text):
            encoded = tokenizer.encode(text)
            inputs = {'input_ids': np.array([encoded.ids], dtype=np.int64), 'attention_mask': np.array([encoded.attention_mask], dtype=np.int64), 'token_type_ids': np.array([encoded.type_ids], dtype=np.int64)}
            hidden = session.run(None, {item.name: inputs[item.name] for item in session.get_inputs()})[0][0]
            mask = np.array(encoded.attention_mask)[:, None]
            vector = (hidden * mask).sum(axis=0) / max(mask.sum(), 1)
            return vector / max(np.linalg.norm(vector), 1e-9)
        query = embed(question[:2000])
        scored = [(item['id'], float(np.dot(query, embed(item['content'])))) for item in passages]
        return {'ids': [item[0] for item in sorted(scored, key=lambda item: -item[1])], 'model': 'all-MiniLM-L6-v2 int8 CPU'}

def public_url(value):
    parsed = urlparse(value)
    if parsed.scheme not in ('https', 'http') or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 80, 443):
        raise ValueError('Only public HTTP/HTTPS URLs on standard ports are supported.')
    addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443)
    if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
        raise ValueError('Local, private and reserved network addresses are blocked.')
    return value

def youtube(value):
    host = (urlparse(value).hostname or '').lower()
    return host in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com')

def fetch_public(value, maximum=20_000_000):
    # Pin each request to a validated address so DNS rebinding cannot reach private networks.
    for _ in range(6):
        public_url(value)
        parsed = urlparse(value)
        port = parsed.port or (443 if parsed.scheme == 'https' else 80)
        address = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)[0][4][0]
        if not ipaddress.ip_address(address).is_global:
            raise ValueError('The source resolved to a private address.')
        pool = urllib3.HTTPSConnectionPool(address, port, server_hostname=parsed.hostname, assert_hostname=parsed.hostname, ssl_context=ssl.create_default_context(cafile=os.environ.get('REQUESTS_CA_BUNDLE') or certifi.where())) if parsed.scheme == 'https' else urllib3.HTTPConnectionPool(address, port)
        path = (parsed.path or '/') + (f'?{parsed.query}' if parsed.query else '')
        response = pool.urlopen('GET', path, headers={'Host': parsed.netloc, 'User-Agent': 'Daybook-Notebook/1.0'}, preload_content=False, redirect=False, retries=False, timeout=urllib3.Timeout(connect=10, read=60))
        if response.status in (301, 302, 303, 307, 308):
            from urllib.parse import urljoin
            value = urljoin(value, response.headers['Location'])
            response.close(); pool.close()
            continue
        if response.status >= 400:
            response.close(); pool.close()
            raise ValueError(f'Source returned HTTP {response.status}.')
        chunks, size = [], 0
        for chunk in response.stream(65536):
            size += len(chunk)
            if size > maximum:
                response.close(); pool.close()
                raise ValueError('Source exceeds the 20 MB web extraction limit; upload the file instead.')
            chunks.append(chunk)
        mime = response.headers.get('Content-Type', '')
        response.close(); pool.close()
        return b''.join(chunks), mime
    raise ValueError('Too many source redirects.')

def transcribe(path, translate=False):
    global MODEL
    with INFERENCE:
        if MODEL is None:
            MODEL = WhisperModel('tiny', device='cpu', compute_type='int8', cpu_threads=min(4, os.cpu_count() or 2), num_workers=1)
        text, language, offset = [], None, 0.0
        def infer(samples):
            nonlocal language, offset
            audio = np.frombuffer(samples, dtype=np.int16).astype(np.float32) / 32768.0
            segments, info = MODEL.transcribe(audio, beam_size=1, vad_filter=True, language=language, task='translate' if translate else 'transcribe', condition_on_previous_text=False)
            language = language or info.language
            text.extend(f'[{offset + segment.start:.1f}s] {segment.text.strip()}' for segment in segments)
            offset += len(audio) / 16000
        # Decode in bounded 30-second PCM windows; faster-whisper otherwise decodes the entire file.
        window = bytearray()
        size = 30 * 16000 * 2
        resampler = av.AudioResampler(format='s16', layout='mono', rate=16000)
        with av.open(str(path)) as container:
            for frame in container.decode(audio=0):
                for converted in resampler.resample(frame):
                    window.extend(converted.to_ndarray().tobytes())
                    while len(window) >= size:
                        infer(bytes(window[:size]))
                        del window[:size]
            for converted in resampler.resample(None):
                window.extend(converted.to_ndarray().tobytes())
        if window:
            infer(bytes(window))
        return {'text': '\n'.join(text), 'language': language}

def expand(value):
    public_url(value)
    if not youtube(value):
        return {'urls': [value]}
    with yt_dlp.YoutubeDL({'quiet': True, 'js_runtimes': {'node': {}}, 'socket_timeout': 20, 'retries': 1, 'extract_flat': 'in_playlist', 'skip_download': True, 'ignoreerrors': False}) as downloader:
        data = downloader.extract_info(value, download=False)
    entries = data.get('entries')
    if entries is None:
        return {'urls': [f"https://www.youtube.com/watch?v={data['id']}"]}
    urls = []
    for entry in entries:
        if not entry or not entry.get('id'):
            raise ValueError('A playlist item is private or unavailable. Import accessible videos separately.')
        urls.append(f"https://www.youtube.com/watch?v={entry['id']}")
    return {'urls': list(dict.fromkeys(urls))}

def extract(value, translate=False):
    public_url(value)
    if not youtube(value):
        content, mime = fetch_public(value)
        if 'html' not in mime and not mime.startswith('text/'):
            raise ValueError('This link is a binary document. Download it and use Upload files.')
        soup = BeautifulSoup(content, 'html.parser')
        title = soup.title.get_text(' ', strip=True) if soup.title else value
        for element in soup(['script', 'style', 'nav', 'footer', 'noscript']):
            element.decompose()
        return {'title': title, 'text': soup.get_text('\n', strip=True)}
    with tempfile.TemporaryDirectory(prefix='daybook-') as directory:
        options = {'quiet': True, 'js_runtimes': {'node': {}}, 'socket_timeout': 20, 'retries': 1, 'skip_download': True, 'noplaylist': True, 'writesubtitles': True, 'writeautomaticsub': True, 'subtitleslangs': ['en' if translate else 'all', '-live_chat'], 'subtitlesformat': 'json3', 'outtmpl': str(Path(directory) / '%(id)s.%(ext)s')}
        with yt_dlp.YoutubeDL(options) as downloader:
            data = downloader.extract_info(value, download=False)
            subtitles = data.get('subtitles') or data.get('automatic_captions') or {}
            preferred = 'en' if 'en' in subtitles else next(iter(subtitles), None)
            if preferred and (not translate or preferred == 'en'):
                formats = subtitles[preferred]
                subtitle = next((item for item in formats if item.get('ext') == 'json3'), None)
                if subtitle:
                    raw, _ = fetch_public(subtitle['url'])
                    captions = json.loads(raw)
                    lines = [''.join(segment.get('utf8', '') for segment in event.get('segs', [])) for event in captions.get('events', [])]
                    text = '\n'.join(line for line in lines if line.strip())
                    if text.strip():
                        return {'title': data['title'], 'text': text, 'method': 'captions'}
        # Download an audio-only stream. No full video or full PCM buffer is held in RAM.
        with yt_dlp.YoutubeDL({'quiet': True, 'js_runtimes': {'node': {}}, 'socket_timeout': 20, 'retries': 1, 'noplaylist': True, 'format': 'bestaudio/best', 'outtmpl': str(Path(directory) / 'audio.%(ext)s'), 'max_filesize': 250_000_000}) as downloader:
            info = downloader.extract_info(value, download=True)
            audio = downloader.prepare_filename(info)
        return {'title': data['title'], **transcribe(audio, translate), 'method': 'local-whisper'}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass  # Do not log source URLs, transcripts or connection tokens.

    def allowed(self):
        return self.headers.get('Origin', '') in ORIGINS and self.headers.get('Host') in ('127.0.0.1:8765', 'localhost:8765')

    def respond_headers(self, status):
        self.send_response(status)
        if self.allowed():
            self.send_header('Access-Control-Allow-Origin', self.headers['Origin'])
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')

    def do_OPTIONS(self):
        self.respond_headers(204 if self.allowed() else 403)
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.end_headers()

    def do_POST(self):
        if not self.allowed() or not secrets.compare_digest(self.headers.get('Authorization', ''), f'Bearer {TOKEN}'):
            self.respond_headers(403)
            self.end_headers()
            self.wfile.write(b'{"error":"Local helper origin or token not authorized."}')
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 110_000_000:
                raise ValueError('Request is empty or exceeds the 80 MB audio limit.')
            body = json.loads(self.rfile.read(size))
            if self.path == '/health':
                result = {'ok': True, 'model': 'Whisper tiny CPU int8', 'loaded': MODEL is not None}
            elif self.path == '/expand':
                result = expand(body['url'])
            elif self.path == '/rank':
                result = rank_passages(body['question'], body['passages'])
            elif self.path == '/extract':
                result = extract(body['url'], body.get('translate', False))
            elif self.path == '/transcribe':
                suffix = Path(body.get('name', 'audio.webm')).suffix
                if not re.fullmatch(r'\.[a-zA-Z0-9]{1,8}', suffix):
                    suffix = '.webm'
                with tempfile.TemporaryDirectory(prefix='daybook-') as directory:
                    path = Path(directory) / f'audio{suffix}'
                    path.write_bytes(base64.b64decode(body['audio'], validate=True))
                    result = transcribe(path, body.get('translate', False))
            else:
                raise ValueError('Unknown local operation.')
            self.respond_headers(200)
        except Exception as error:
            result = {'error': str(error)[:1000]}
            self.respond_headers(400)
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

if __name__ == '__main__':
    print('Daybook local helper: http://127.0.0.1:8765', flush=True)
    print(f'Connection token (paste in Notebook): {TOKEN}', flush=True)
    print('Whisper tiny/int8 loads on first transcription; Ctrl+C stops the helper.', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 8765), Handler).serve_forever()
