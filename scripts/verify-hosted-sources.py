import os
from pathlib import Path
import sys
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.ingestion import public_url, expand, sign_audio, verify_audio
from api.sources import authenticate, CLIENT_ID, SESSIONS
import io

for url in ['http://127.0.0.1', 'http://[::1]', 'http://169.254.169.254', 'https://user:pass@example.com', 'file:///etc/passwd']:
    try:
        public_url(url)
        raise AssertionError('Unsafe URL accepted')
    except ValueError:
        pass
os.environ['DAYBOOK_SESSION_KEY'] = 'test-only-ticket-key'
with patch('server.ingestion.public_url', lambda value: value):
    ticket = sign_audio('https://r1.googlevideo.com/videoplayback?test=1', 'user-a', 'audio/mp4')
    assert verify_audio(ticket, 'user-a')['mime'] == 'audio/mp4'
    for wrong_ticket, user in [(ticket, 'user-b'), (ticket + 'changed', 'user-a')]:
        try:
            verify_audio(wrong_ticket, user)
            raise AssertionError('Invalid ticket accepted')
        except ValueError:
            pass
    try:
        sign_audio('https://attacker.example/audio', 'user-a', 'audio/mp4')
        raise AssertionError('Non-YouTube audio allowed')
    except ValueError:
        pass
class FakeDownloader:
    def __init__(self, options): self.options = options
    def __enter__(self): return self
    def __exit__(self, *_): pass
    def extract_info(self, *_args, **_kwargs):
        start = self.options.get('playliststart', 1)
        return {'entries': [{'id': str(index)} for index in range(start, start + 100)]}
with patch('server.ingestion.yt_dlp.YoutubeDL', FakeDownloader), patch('server.ingestion.public_url', lambda value: value):
    first = expand('https://www.youtube.com/playlist?list=test', 0)
    second = expand('https://www.youtube.com/playlist?list=test', first['nextCursor'])
    assert len(first['urls']) == len(second['urls']) == 100
    assert first['urls'][0] != second['urls'][0]
headers = {'Origin': 'https://daybook-app-s-bb1a.vercel.app', 'Authorization': 'Bearer test-google-access-token'}
with patch('api.sources.urllib.request.urlopen', lambda *_args, **_kwargs: io.BytesIO(b'{"aud":"' + CLIENT_ID.encode() + b'","sub":"verified-user","expires_in":3600}')):
    assert authenticate(headers) == 'verified-user'
    assert authenticate(headers) == 'verified-user'
SESSIONS.clear()
with patch('api.sources.urllib.request.urlopen', lambda *_args, **_kwargs: io.BytesIO(b'{"aud":"other-app","sub":"verified-user","expires_in":3600}')):
    try:
        authenticate(headers)
        raise AssertionError('Another OAuth client was accepted')
    except PermissionError:
        pass
try:
    authenticate({**headers, 'Origin': 'https://attacker.example'})
    raise AssertionError('Cross-origin request accepted')
except PermissionError:
    pass
print('Hosted source checks passed: SSRF boundaries, paginated playlists, signed audio tickets, tampering and cross-user ticket rejection.')
