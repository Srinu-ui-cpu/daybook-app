from http.server import BaseHTTPRequestHandler
import hashlib
import json
import os
import time
import ssl
import certifi
import urllib.request
import urllib.error
from server.ingestion import expand, extract, audio_chunk

ORIGINS = {'https://daybook-app-s-bb1a.vercel.app', 'https://daybook-app-eta.vercel.app', 'http://localhost:5173', 'http://127.0.0.1:5173'}
if os.environ.get('VERCEL_URL'): ORIGINS.add('https://' + os.environ['VERCEL_URL'])
CLIENT_ID = '616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com'
SESSIONS = {}
RATE = {}

def authenticate(headers):
    if headers.get('Origin') not in ORIGINS: raise PermissionError('Invalid request origin.')
    authorization = headers.get('Authorization', '')
    if not authorization.startswith('Bearer '): raise PermissionError('Connect Google Drive before importing links.')
    token = authorization[7:]
    if not 10 <= len(token) <= 4096: raise PermissionError('Invalid Google session.')
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    cached = SESSIONS.get(token_hash)
    if cached and cached[1] > time.time(): return cached[0]
    from urllib.parse import urlencode
    request = urllib.request.Request('https://oauth2.googleapis.com/tokeninfo?' + urlencode({'access_token': token}))
    try:
        with urllib.request.urlopen(request, timeout=15, context=ssl.create_default_context(cafile=certifi.where())) as response: data = json.load(response)
    except Exception:
        raise PermissionError('Google session expired or could not be verified. Renew Drive access and try again.') from None
    if data.get('aud') != CLIENT_ID or not data.get('sub') or int(data.get('expires_in', 0)) <= 0: raise PermissionError('This token was not issued for Daybook.')
    if len(SESSIONS) > 1000: SESSIONS.clear()
    SESSIONS[token_hash] = (data['sub'], time.time() + 60)
    return data['sub']

class handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_GET(self):
        self.send_json(200, {'service': 'Daybook hosted source importer', 'authentication': 'Google sign-in required for imports'})
    def send_json(self, status, body):
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(json.dumps(body, ensure_ascii=False).encode())
    def do_POST(self):
        try:
            user = authenticate(self.headers)
            now = int(time.time() // 60)
            count, window = RATE.get(user, (0, now))
            if now != window: count = 0
            if count >= 120: return self.send_json(429, {'error': 'Too many import requests. Wait a minute before retrying.'})
            if len(RATE) > 10000: RATE.clear()
            RATE[user] = (count + 1, now)
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 32000: return self.send_json(413, {'error': 'Source request is empty or too large.'})
            data = json.loads(self.rfile.read(length))
            action = data.get('action')
            if action == 'expand': result = expand(data['url'], data.get('cursor', 0))
            elif action == 'extract': result = extract(data['url'], user, data.get('translate', False), data.get('language', 'en'))
            elif action == 'audio':
                content, total, mime = audio_chunk(data['ticket'], user, data.get('offset', 0))
                self.send_response(200)
                self.send_header('Content-Type', mime)
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Daybook-Total', str(total))
                self.end_headers()
                self.wfile.write(content)
                return
            else: raise ValueError('Unknown source operation.')
            self.send_json(200, result)
        except PermissionError as error:
            self.send_json(401, {'error': str(error)})
        except (ValueError, KeyError, TypeError) as error:
            self.send_json(400, {'error': str(error)[:500]})
        except Exception:
            self.send_json(502, {'error': 'The source could not be imported. It may block automated access or be temporarily unavailable. Try again later or upload the transcript/file.'})
