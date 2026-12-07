"""Public source extraction for the hosted website. No diary text, AI keys or ML models."""
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import socket
import ssl
import time
from urllib.parse import urlparse, urljoin
import certifi
import urllib3
from bs4 import BeautifulSoup
import yt_dlp

def public_url(value):
    parsed = urlparse(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 80, 443):
        raise ValueError('Use a public HTTP or HTTPS source URL on a standard port.')
    addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
        raise ValueError('Private, local and reserved source addresses are blocked.')
    return value

def fetch_public(value, maximum=3_000_000, headers=None):
    for _ in range(6):
        public_url(value)
        parsed = urlparse(value)
        port = parsed.port or (443 if parsed.scheme == 'https' else 80)
        address = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)[0][4][0]
        if not ipaddress.ip_address(address).is_global:
            raise ValueError('Source resolved to a private address.')
        pool = urllib3.HTTPSConnectionPool(address, port, server_hostname=parsed.hostname, assert_hostname=parsed.hostname, ssl_context=ssl.create_default_context(cafile=certifi.where())) if parsed.scheme == 'https' else urllib3.HTTPConnectionPool(address, port)
        path = (parsed.path or '/') + (f'?{parsed.query}' if parsed.query else '')
        response = pool.urlopen('GET', path, headers={'Host': parsed.netloc, 'User-Agent': 'Mozilla/5.0 Daybook/1.0', **(headers or {})}, preload_content=False, redirect=False, retries=False, timeout=urllib3.Timeout(connect=10, read=45))
        try:
            if response.status in (301, 302, 303, 307, 308):
                value = urljoin(value, response.headers['Location'])
                continue
            if response.status == 429:
                raise ValueError('This source is rate-limiting imports (HTTP 429). Wait before retrying, or upload a transcript.')
            if response.status >= 400:
                raise ValueError(f'This source returned HTTP {response.status}. It may block automated access.')
            chunks, size = [], 0
            for chunk in response.stream(65536):
                size += len(chunk)
                if size > maximum:
                    raise ValueError('This response is too large for a hosted import. Upload a smaller file or transcript.')
                chunks.append(chunk)
            return b''.join(chunks), dict(response.headers), response.status
        finally:
            response.close(); pool.close()
    raise ValueError('Too many source redirects.')

def youtube(value):
    return (urlparse(value).hostname or '').lower() in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be')

OPTIONS = {'quiet': True, 'no_warnings': True, 'socket_timeout': 15, 'retries': 0, 'extractor_retries': 0, 'js_runtimes': {'node': {}}}
def expand(value, cursor=0):
    public_url(value)
    if not youtube(value):
        return {'urls': [value], 'nextCursor': None}
    cursor = int(cursor)
    if cursor < 0:
        raise ValueError('Invalid playlist cursor.')
    with yt_dlp.YoutubeDL({**OPTIONS, 'extract_flat': 'in_playlist', 'skip_download': True, 'ignoreerrors': False, 'playliststart': cursor + 1, 'playlistend': cursor + 100}) as downloader:
        data = downloader.extract_info(value, download=False)
    entries = data.get('entries')
    if entries is None:
        return {'urls': [f"https://www.youtube.com/watch?v={data['id']}"], 'nextCursor': None}
    urls = []
    unavailable = 0
    for entry in entries:
        if not entry or not entry.get('id'):
            unavailable += 1
            continue
        urls.append(f"https://www.youtube.com/watch?v={entry['id']}")
    return {'urls': list(dict.fromkeys(urls)), 'nextCursor': cursor + 100 if len(urls) + unavailable == 100 else None, 'unavailable': unavailable}

def signing_key():
    key = os.environ.get('DAYBOOK_SESSION_KEY')
    if not key:
        raise ValueError('The site’s audio-download signing key is not configured.')
    return key.encode()

def sign_audio(url, user, mime):
    public_url(url)
    if not (urlparse(url).hostname or '').endswith('.googlevideo.com'):
        raise ValueError('Only YouTube audio streams can be relayed.')
    payload = base64.urlsafe_b64encode(json.dumps({'url': url, 'user': user, 'mime': mime, 'expires': int(time.time()) + 1800}).encode()).decode().rstrip('=')
    signature = hmac.new(signing_key(), payload.encode(), hashlib.sha256).hexdigest()
    return f'{payload}.{signature}'

def verify_audio(ticket, user):
    try:
        payload, signature = ticket.rsplit('.', 1)
        expected = hmac.new(signing_key(), payload.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, signature):
            raise ValueError()
        data = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
        if data['user'] != user or data['expires'] < time.time() or not (urlparse(data['url']).hostname or '').endswith('.googlevideo.com'):
            raise ValueError()
        return data
    except (ValueError, KeyError, TypeError):
        raise ValueError('Invalid, expired or mismatched audio download ticket.') from None

def extract(value, user, translate=False, language='en'):
    public_url(value)
    if not youtube(value):
        content, headers, _ = fetch_public(value)
        mime = headers.get('Content-Type', headers.get('content-type', ''))
        if 'html' not in mime and not mime.startswith('text/'):
            raise ValueError('This link is a binary document. Download it and use Upload files.')
        soup = BeautifulSoup(content, 'html.parser')
        title = soup.title.get_text(' ', strip=True) if soup.title else value
        for node in soup(['script', 'style', 'nav', 'footer', 'noscript']): node.decompose()
        return {'title': title, 'text': soup.get_text('\n', strip=True)}
    with yt_dlp.YoutubeDL({**OPTIONS, 'skip_download': True, 'noplaylist': True}) as downloader:
        data = downloader.extract_info(value, download=False)
    subtitles = data.get('subtitles') or data.get('automatic_captions') or {}
    preferred = 'en' if translate else language.split('-')[0]
    language = preferred if preferred in subtitles else next(iter(subtitles), None)
    if language and (not translate or language == 'en'):
        subtitle = next((item for item in subtitles[language] if item.get('ext') == 'json3'), None)
        if subtitle:
            content, _, _ = fetch_public(subtitle['url'])
            captions = json.loads(content)
            text = '\n'.join(''.join(segment.get('utf8', '') for segment in event.get('segs', [])) for event in captions.get('events', []))
            if text.strip(): return {'title': data['title'], 'text': text, 'method': 'captions'}
    formats = [item for item in data.get('formats', []) if item.get('vcodec') == 'none' and item.get('acodec') != 'none' and item.get('url') and item.get('protocol') in ('https', 'http')]
    formats.sort(key=lambda item: (item.get('ext') != 'm4a', item.get('abr') or 999))
    if not formats:
        raise ValueError('YouTube did not expose captions or a playable audio stream. Upload a transcript or audio file instead.')
    audio = formats[0]
    return {'title': data['title'], 'audioTicket': sign_audio(audio['url'], user, 'audio/mp4' if audio.get('ext') == 'm4a' else 'audio/webm'), 'method': 'browser-whisper'}

def audio_chunk(ticket, user, offset):
    data = verify_audio(ticket, user)
    offset = int(offset)
    if not 0 <= offset < 40_000_000: raise ValueError('Audio offset is out of bounds.')
    content, headers, status = fetch_public(data['url'], 1_000_000, {'Range': f'bytes={offset}-{offset + 999_999}'})
    content_range = headers.get('Content-Range', headers.get('content-range', ''))
    total = int(content_range.rsplit('/', 1)[1]) if status == 206 and '/' in content_range else len(content)
    if status != 206 and offset: raise ValueError('This audio source does not support ranged downloads.')
    if total > 40_000_000: raise ValueError('This audio exceeds the 40 MB on-device limit. Upload a shorter recording or transcript.')
    return content, total, data['mime']
