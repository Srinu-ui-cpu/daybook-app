import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import wave
import requests
import server

for url in ['http://127.0.0.1', 'http://[::1]', 'https://user:pass@example.com', 'http://example.com:8765', 'file:///etc/passwd']:
    try:
        server.public_url(url)
        raise AssertionError(f'Unsafe URL accepted: {url}')
    except ValueError:
        pass

windows = []
class FakeModel:
    def transcribe(self, audio, **kwargs):
        windows.append(len(audio))
        return iter([SimpleNamespace(start=0, text='bounded window')]), SimpleNamespace(language='en')

with tempfile.TemporaryDirectory() as directory:
    path = Path(directory) / '65-seconds.wav'
    with wave.open(str(path), 'wb') as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(b'\0\0' * 65 * 16000)
    with patch.object(server, 'MODEL', FakeModel()):
        result = server.transcribe(path)
assert windows == [480000, 480000, 80000], windows
assert '[60.0s]' in result['text']

class FakeDownloader:
    def __init__(self, _): pass
    def __enter__(self): return self
    def __exit__(self, *_): pass
    def extract_info(self, *_args, **_kwargs): return {'entries': [{'id': str(index)} for index in range(151)]}
with patch.object(server.yt_dlp, 'YoutubeDL', FakeDownloader), patch.object(server, 'public_url', lambda value: value):
    assert len(server.expand('https://youtube.com/playlist?list=test')['urls']) == 151

http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
thread = threading.Thread(target=http.serve_forever, daemon=True)
thread.start()
url = f'http://127.0.0.1:{http.server_port}/health'
headers = {'Host': '127.0.0.1:8765', 'Origin': 'https://daybook-app-s-bb1a.vercel.app'}
assert requests.post(url, json={}, headers=headers).status_code == 403
headers['Authorization'] = f'Bearer {server.TOKEN}'
assert requests.post(url, json={}, headers=headers).json()['ok'] is True
headers['Origin'] = 'https://attacker.example'
assert requests.post(url, json={}, headers=headers).status_code == 403
http.shutdown()
print('Helper checks passed: URL boundaries, bounded PCM decoding, full playlist expansion, token and origin isolation.')
